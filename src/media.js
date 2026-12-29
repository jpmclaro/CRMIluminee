import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { Refused } from './inbox.js';

const exec = promisify(execFile);
export const MAX = 50 * 1024 * 1024;
// Só estes tipos abrem na tela. A extensão vem daqui, nunca do nome enviado.
const TYPES = {
  'image/jpeg': ['imagem', 'jpg'], 'image/png': ['imagem', 'png'], 'image/webp': ['imagem', 'webp'],
  'video/mp4': ['video', 'mp4'], 'video/quicktime': ['video', 'mov'], 'video/webm': ['video', 'webm'], 'video/3gpp': ['video', '3gp'],
  'audio/ogg': ['audio', 'ogg'], 'audio/mpeg': ['audio', 'mp3'], 'audio/mp4': ['audio', 'm4a'], 'audio/x-m4a': ['audio', 'm4a'],
  'audio/aac': ['audio', 'aac'], 'audio/wav': ['audio', 'wav'], 'audio/x-wav': ['audio', 'wav'], 'audio/webm': ['audio', 'webm'],
  'audio/amr': ['audio', 'amr'], 'audio/3gpp': ['audio', '3gp'], 'application/pdf': ['documento', 'pdf'],
};
const clean = (mime) => String(mime ?? '').split(';')[0].trim().toLowerCase();
const safeName = (name) => String(name ?? '').replace(/[\x00-\x1f\x7f/\\"]/g, '').slice(0, 120);

export function createMedia(root) {
  const dir = (tenantId) => path.join(root, tenantId);
  const full = (tenantId, file) => path.join(dir(tenantId), path.basename(file));

  // Grava o fluxo no disco, parando se passar do limite.
  async function write(tenantId, stream, ext) {
    await fs.mkdir(dir(tenantId), { recursive: true });
    const file = `${crypto.randomUUID()}.${ext}`;
    let size = 0;
    const limit = new Transform({ transform(chunk, _, done) {
      size += chunk.length;
      done(size > MAX ? new Refused('O arquivo passa de 50 MB') : null, chunk);
    } });
    try {
      await pipeline(stream, limit, createWriteStream(full(tenantId, file)));
      if (!size) throw new Refused('O arquivo está vazio');
    } catch (e) { await fs.rm(full(tenantId, file), { force: true }); throw e; }
    return file;
  }

  async function convert(tenantId, file, ext, args) {
    const out = `${crypto.randomUUID()}.${ext}`;
    try {
      await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-i', full(tenantId, file), '-map_metadata', '-1', ...args, full(tenantId, out)], { timeout: 180e3 });
    } catch (e) {
      console.error('Falha ao converter mídia:', e.stderr || e.message);
      await fs.rm(full(tenantId, out), { force: true });
      throw new Refused('Não consegui ler este arquivo. Tente outro formato.');
    } finally { await fs.rm(full(tenantId, file), { force: true }); }
    return out;
  }
  const videoCodec = async (p) => (await exec('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', p], { timeout: 20e3 }).catch(() => ({ stdout: '' }))).stdout.trim();

  return {
    path: full,
    remove: (tenantId, file) => fs.rm(full(tenantId, file), { force: true }),

    // O que ela envia: converte para os formatos que o WhatsApp toca e mostra.
    async fromUser(tenantId, stream, mime, name) {
      const [kind, ext] = TYPES[clean(mime)] ?? [];
      if (!kind) throw new Refused('Envie foto, vídeo, áudio ou PDF');
      let file = await write(tenantId, stream, ext);
      let type = clean(mime);
      if (kind === 'audio') {
        file = await convert(tenantId, file, 'ogg', ['-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k']);
        type = 'audio/ogg';
      } else if (kind === 'video' && (type !== 'video/mp4' || (await videoCodec(full(tenantId, file))) !== 'h264')) {
        file = await convert(tenantId, file, 'mp4', ['-vf', "scale='min(1280,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart']);
        type = 'video/mp4';
      } else if (type === 'image/webp') {
        file = await convert(tenantId, file, 'jpg', ['-frames:v', '1']);
        type = 'image/jpeg';
      }
      return { kind, state: 'pronta', mime: type, name: safeName(name), file };
    },

    // O que o cliente manda: guarda como veio. Tipo desconhecido só pode ser baixado.
    async fromClient(tenantId, stream, { kind, mime, name }) {
      const file = await write(tenantId, stream, TYPES[clean(mime)]?.[1] ?? 'bin');
      return { kind, state: 'pronta', mime: clean(mime), name: safeName(name), file };
    },
  };
}
