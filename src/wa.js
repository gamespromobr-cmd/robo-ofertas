import { recordParticipants, snapshotSizes } from './leads.js';
import { tagLinksForGroup } from './analytics.js';
import { getConfig } from './store.js';
import { db as wdb, logEvent } from './db.js';
// Conexão com o WhatsApp como "aparelho conectado" (Baileys).
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion, downloadMediaMessage, Browsers,
  jidNormalizedUser, areJidsSameUser,
} from 'baileys';
import { DATA_DIR } from './store.js';
import { detectStore, isShortener } from './links.js';

const AUTH_DIR = path.join(DATA_DIR, 'whatsapp-auth');
const logger = pino({ level: process.env.WA_LOG_LEVEL || 'warn' });

export class WhatsApp {
  constructor({ onGroupMessage }) {
    this.onGroupMessage = onGroupMessage;
    this.sock = null;
    this.status = 'desconectado';
    this.qr = null; // data URL da imagem do QR
    this.me = null;
    this.groups = new Map(); // jid -> { subject, isAdmin, size }
    this.channels = new Map();
    this.retry = 0;
    this.pairingPhone = null;
  }

  async start() {
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    // Versão atual do WhatsApp Web (a lista da biblioteca fica velha e o WhatsApp recusa com código 405)
    try {
      const r = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10000) });
      if (r?.isLatest) version = r.version;
    } catch { /* tenta a da biblioteca */ }
    if (!version) {
      try { ({ version } = await fetchLatestBaileysVersion()); } catch { /* usa a padrão */ }
    }
    if (this.retry === 0 || this.lastVersion !== String(version)) console.log('[wa] versão do WhatsApp Web:', String(version));
    this.lastVersion = String(version);
    const sock = makeWASocket({
      version,
      auth: state,
      logger,
      browser: Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: true,
    });
    this.sock = sock;
    this.status = 'conectando';
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (u) => {
      if (u.qr) {
        this.status = 'aguardando QR';
        this.retry = 0;
        this.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 300 });
        if (this.pairingPhone && !sock.authState.creds.registered) {
          try {
            this.pairingCode = await sock.requestPairingCode(this.pairingPhone);
          } catch (e) {
            console.error('[wa] código de pareamento:', e.message);
          }
          this.pairingPhone = null;
        }
      }
      if (u.connection === 'open') {
        this.status = 'conectado';
        this.qr = null;
        this.pairingCode = null;
        this.retry = 0;
        this.me = sock.user;
        console.log('[wa] conectado como', sock.user?.id);
        this.refreshGroups().catch((e) => console.error('[wa] grupos:', e.message));
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        console.log('[wa] conexão fechada, código', code);
        if (loggedOut) {
          this.status = 'desconectado (saiu do aparelho)';
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
          setTimeout(() => this.start(), 2000);
        } else {
          this.status = 'reconectando';
          // 515 = WhatsApp pede reinício logo após escanear; 408 = QR expirou. Os dois reconectam na hora.
          const quick = code === DisconnectReason.restartRequired || code === DisconnectReason.timedOut;
          const wait = quick ? 500 : Math.min(60000, 2000 * 2 ** this.retry++);
          setTimeout(() => this.start(), wait);
        }
      }
    });

    sock.ev.on('groups.update', () => this.refreshGroups().catch(() => {}));
    sock.ev.on('group-participants.update', (ev) => {
      try { recordParticipants(ev, (jid) => !!this.groups.get(jid)?.isAdmin); } catch (e) { console.error('[leads]', e.message); }
      if (this.me && ev.participants?.some((p) => this.isMe(typeof p === 'string' ? p : p?.id))) this.refreshGroups().catch(() => {});
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        try {
          await this.handleMessage(msg);
        } catch (e) {
          console.error('[wa] erro ao tratar mensagem:', e);
        }
      }
    });
  }

  isMe(jid) {
    if (!jid || !this.me) return false;
    return areJidsSameUser(jid, this.me.id) || (this.me.lid && areJidsSameUser(jid, this.me.lid));
  }

  async refreshGroups() {
    if (!this.sock) return;
    const all = await this.sock.groupFetchAllParticipating();
    const map = new Map();
    for (const [jid, g] of Object.entries(all)) {
      const meP = g.participants?.find((p) => this.isMe(p.id) || this.isMe(p.lid) || this.isMe(p.phoneNumber));
      map.set(jid, {
        jid,
        subject: g.subject,
        size: g.participants?.length || g.size || 0,
        isAdmin: !!meP?.admin,
        announce: !!g.announce,
      });
    }
    this.groups = map;
    try { snapshotSizes([...map.values()]); } catch (e) { console.error('[leads] tamanhos', e.message); }
    return map;
  }

  // ---- Proteção dos seus grupos ----
  async adminsOf(jid) {
    this.adminCache ||= new Map();
    const c = this.adminCache.get(jid);
    if (c && Date.now() - c.at < 5 * 60000) return c.set;
    const meta = await this.sock.groupMetadata(jid);
    const set = new Set();
    for (const p of meta.participants || []) if (p.admin) for (const id of [p.id, p.lid, p.phoneNumber]) if (id) set.add(jidNormalizedUser(id));
    this.adminCache.set(jid, { at: Date.now(), set });
    return set;
  }
  async protect(jid, msg, text) {
    const cfg = getConfig().protection || {};
    if (!(cfg.groups || []).includes(jid)) return;
    const sender = msg.key.participant || msg.participant || '';
    if (!sender) return;
    const admins = await this.adminsOf(jid);
    if (admins.has(jidNormalizedUser(sender)) || (msg.key.participantPn && admins.has(jidNormalizedUser(msg.key.participantPn)))) return;
    const hasLink = /https?:\/\/|www\.|chat\.whatsapp\.com|wa\.me\//i.test(text || '');
    const isMedia = !!(msg.message?.imageMessage || msg.message?.videoMessage || msg.message?.documentMessage || msg.message?.stickerMessage);
    if (!hasLink && !(cfg.allMessages) && !(cfg.media && isMedia)) return;
    await this.sock.sendMessage(jid, { delete: msg.key });
    const who = String(msg.key.participantPn || sender).split('@')[0];
    wdb.prepare('INSERT INTO protection_log (at, jid, sender, reason, preview) VALUES (?, ?, ?, ?, ?)').run(Date.now(), jid, `${who.slice(0, 4)}••••${who.slice(-4)}`,
      hasLink ? 'link de quem não é admin' : isMedia ? 'mídia de quem não é admin' : 'mensagem de quem não é admin', String(text || '').slice(0, 120));
    logEvent('protecao', 'mensagem apagada', { grupo: this.groups.get(jid)?.subject, motivo: hasLink ? 'link' : 'outra' });
    return true;
  }

  // ---- Gerenciamento dos seus grupos (só onde o número do robô é admin) ----
  adminOnly(jid) {
    if (!this.sock || this.status !== 'conectado') throw new Error('WhatsApp não conectado');
    if (!this.groups.get(jid)?.isAdmin) throw new Error('o robô não é admin desse grupo');
  }
  async inviteLink(jid, revoke = false) {
    this.adminOnly(jid);
    const code = revoke ? await this.sock.groupRevokeInvite(jid) : await this.sock.groupInviteCode(jid);
    return `https://chat.whatsapp.com/${code}`;
  }
  async setDescription(jid, text) { this.adminOnly(jid); await this.sock.groupUpdateDescription(jid, text); }
  async setSetting(jid, setting) {
    this.adminOnly(jid);
    if (!['announcement', 'not_announcement', 'locked', 'unlocked'].includes(setting)) throw new Error('opção inválida');
    await this.sock.groupSettingUpdate(jid, setting);
  }
  async setApproval(jid, on) {
    this.adminOnly(jid);
    if (typeof this.sock.groupJoinApprovalMode !== 'function') throw new Error('essa versão do WhatsApp do robô não tem aprovação para entrar');
    await this.sock.groupJoinApprovalMode(jid, on ? 'on' : 'off');
  }
  async groupInfo(jid) {
    this.adminOnly(jid);
    const m = await this.sock.groupMetadata(jid);
    return { jid, subject: m.subject, desc: m.desc || '', size: m.participants?.length || 0, announce: !!m.announce, restrict: !!m.restrict, joinApproval: !!m.joinApprovalMode,
      admins: (m.participants || []).filter((p) => p.admin).length };
  }

  listGroups() {
    return [...this.groups.values()].sort((a, b) => a.subject.localeCompare(b.subject, 'pt-BR'));
  }

  async requestPairing(phone) {
    this.pairingPhone = phone.replace(/\D/g, '');
    if (this.sock && !this.sock.authState.creds.registered) {
      this.pairingCode = await this.sock.requestPairingCode(this.pairingPhone);
      this.pairingPhone = null;
    }
    return this.pairingCode;
  }

  async logout() {
    try {
      await this.sock?.logout();
    } catch {
      /* ignora */
    }
  }

  async handleMessage(msg) {
    const jid = msg.key?.remoteJid;
    if (jid && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))) return this.handlePrivate(msg);
    if (!jid || !jid.endsWith('@g.us') && !jid.endsWith('@newsletter')) return;
    if (msg.key.fromMe) return; // não reprocessa o que nós mesmos mandamos
    const m = unwrap(msg.message);
    if (!m) return;
    const text =
      m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';
    // Proteção: nos seus grupos marcados, apaga mensagem com link/convite de quem não é admin
    if (this.groups.get(jid)?.isAdmin) {
      try { if (await this.protect(jid, msg, text)) return; } catch (e) { console.error('[proteção]', e.message); }
    }
    let mediaType = m.imageMessage ? 'image' : m.videoMessage ? 'video' : null;
    let imageHash = null;
    if (m.imageMessage?.fileSha256) imageHash = Buffer.from(m.imageMessage.fileSha256).toString('hex');
    let getMedia = mediaType
      ? () => downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: this.sock.updateMediaMessage })
      : null;
    // Muitos grupos postam a foto como "prévia do link" (texto com imagem em cima), não como foto.
    // Usamos só a miniatura que já vem dentro da mensagem (poucos KB, sem baixar nada), para mostrar no Feed
    // enquanto o link da loja não é encontrado. Com o link da loja, o Feed passa a mostrar a foto da própria loja.
    // Se a prévia é de um link direto da loja (meli.la, amzn.to, shopee...), a imagem é a foto da própria loja:
    // aí baixa em boa qualidade e trata como foto normal (vale para o Feed, publicar e espelhar).
    let fromPreview = false;
    let storePreview = false;
    const ext = m.extendedTextMessage;
    if (!mediaType && (ext?.jpegThumbnail?.length || ext?.thumbnailDirectPath)) {
      const pv = String(ext.matchedText || ext.canonicalUrl || '');
      let pvUrl = null;
      try { pvUrl = pv ? new URL(/^https?:/.test(pv) ? pv : 'https://' + pv).toString() : null; } catch { pvUrl = null; }
      storePreview = !!pvUrl && !!(detectStore(pvUrl) || (isShortener(pvUrl) && /meli\.la|amzn|link\.amazon|shope|aliexpress|magalu/i.test(pvUrl)));
      mediaType = 'image';
      fromPreview = !storePreview;
      if (ext.thumbnailSha256) imageHash = Buffer.from(ext.thumbnailSha256).toString('hex');
      const small = ext.jpegThumbnail?.length ? Buffer.from(ext.jpegThumbnail) : null;
      getMedia = async () => {
        if (storePreview && ext.thumbnailDirectPath && ext.mediaKey) {
          try {
            const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: this.sock.updateMediaMessage });
            if (buf?.length) return buf;
          } catch { /* usa a miniatura */ }
        }
        if (small) return small;
        throw new Error('prévia sem imagem');
      };
    }
    const previewUrl = ext?.matchedText || ext?.canonicalUrl || '';
    // Imagem da prévia em boa qualidade (só baixa se o espelho for usar: posts de campanha/cupom)
    const previewHQ = fromPreview ? async () => {
      if (ext.thumbnailDirectPath && ext.mediaKey) {
        try {
          const buf = await downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: this.sock.updateMediaMessage });
          if (buf?.length) return buf;
        } catch { /* usa a miniatura */ }
      }
      return getMedia();
    } : null;
    await this.onGroupMessage({ source: jid, text, mediaType, getMedia, imageHash, fromPreview, storePreview, previewUrl, previewHQ, raw: msg });
  }

  // Robô no privado: você manda/encaminha uma oferta para o número do robô e ele posta no grupo
  async handlePrivate(msg) {
    const jid = msg.key.remoteJid;
    this.botSent ||= new Set();
    if (this.botSent.has(msg.key.id)) return; // resposta do próprio robô
    const isSelf = !!msg.key.fromMe && this.isMe(jid);
    if (msg.key.fromMe && !isSelf) return;
    const { isAllowedSender, handlePrivate } = await import('./chatbot.js');
    const phone = msg.key.remoteJidAlt || msg.key.senderPn || jid;
    if (!isAllowedSender(phone, isSelf)) return;
    const m = unwrap(msg.message);
    if (!m) return;
    const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || '';
    const ctx = m.extendedTextMessage?.contextInfo || m.imageMessage?.contextInfo || {};
    const mediaType = m.imageMessage ? 'image' : null;
    const getMedia = mediaType ? () => downloadMediaMessage(msg, 'buffer', {}, { logger, reuploadRequest: this.sock.updateMediaMessage }) : null;
    const reply = async (t, image, plain) => {
      const content = image ? { image, caption: t } : { text: plain ? t : `🤖 ${t}` };
      const r = await this.sock.sendMessage(jid, content);
      if (r?.key?.id) { this.botSent.add(r.key.id); if (this.botSent.size > 500) this.botSent.delete(this.botSent.values().next().value); }
      return r;
    };
    try {
      await handlePrivate(this, { jid, text, mediaType, getMedia, forwarded: !!ctx.isForwarded }, reply);
    } catch (e) {
      console.error('[robô privado]', e);
      await reply(`Deu erro: ${e.message}`).catch(() => {});
    }
  }

  async sendToGroup(jid, { text, image, video, linkPreview }) {
    if (!this.sock || this.status !== 'conectado') throw new Error('WhatsApp não conectado');
    text = tagLinksForGroup(text, jid); // cliques ficam marcados com o grupo (Analytics)
    if (image) return this.sock.sendMessage(jid, { image, caption: text });
    if (video) return this.sock.sendMessage(jid, { video, caption: text });
    if (!linkPreview) return this.sock.sendMessage(jid, { text, linkPreview: null });
    return this.sock.sendMessage(jid, { text });
  }

  snapshot() {
    return {
      status: this.status,
      qr: this.qr,
      pairingCode: this.pairingCode || null,
      me: this.me ? { id: jidNormalizedUser(this.me.id), name: this.me.name } : null,
      groups: this.listGroups(),
    };
  }
}

function unwrap(message) {
  let m = message;
  for (let i = 0; i < 5 && m; i++) {
    const inner =
      m.ephemeralMessage?.message || m.viewOnceMessage?.message || m.viewOnceMessageV2?.message ||
      m.documentWithCaptionMessage?.message || m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

export const hashBuffer = (b) => crypto.createHash('sha256').update(b).digest('hex');
