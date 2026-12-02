import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import type { Ctx } from '../context.js';
import { BRAND } from '../../shared/brand.js';

export interface Notification {
  title: string;
  message: string;
  severity: 'warning' | 'info' | 'resolved';
  kind: string;
  device?: { id: string; name: string } | null;
}

export interface ChannelRow {
  id: number;
  name: string;
  type: 'email' | 'webhook' | 'ntfy';
  config: Record<string, any>;
  enabled: boolean;
}

/** Send one notification to one channel. Throws on failure. */
export async function sendToChannel(ctx: Ctx, ch: ChannelRow, n: Notification): Promise<void> {
  const deviceUrl = n.device ? `${ctx.cfg.publicUrl}/devices/${n.device.id}` : ctx.cfg.publicUrl;
  switch (ch.type) {
    case 'email': {
      const s = ctx.cfg.smtp;
      if (!s.host) throw new Error('SMTP is not configured (SMTP_HOST)');
      const to = String(ch.config.to ?? '').trim();
      if (!to) throw new Error('No recipient');
      const transport = nodemailer.createTransport({
        host: s.host,
        port: s.port,
        secure: s.secure,
        auth: s.user ? { user: s.user, pass: s.pass ?? '' } : undefined,
      });
      await transport.sendMail({
        from: s.from,
        to,
        subject: `[${BRAND.name}] ${n.title}`,
        text: `${n.message}\n\n${deviceUrl}\n`,
      });
      return;
    }
    case 'webhook': {
      const url = String(ch.config.url ?? '');
      if (!/^https?:\/\//.test(url)) throw new Error('Webhook URL must be http(s)');
      const body = JSON.stringify({
        source: BRAND.slug,
        kind: n.kind,
        severity: n.severity,
        title: n.title,
        message: n.message,
        device: n.device ?? null,
        url: deviceUrl,
        timestamp: new Date().toISOString(),
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const secret = ctx.box.decrypt(ch.config.secret_enc);
      if (secret) {
        headers['X-KioskHub-Signature'] =
          `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
      }
      const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`Webhook answered HTTP ${res.status}`);
      return;
    }
    case 'ntfy': {
      const url = String(ch.config.url ?? '');
      if (!/^https?:\/\/[^/]+\/[^/]+/.test(url))
        throw new Error('ntfy URL must look like https://ntfy.sh/your-topic');
      const headers: Record<string, string> = {
        Title: n.title,
        Priority: n.severity === 'warning' ? 'high' : 'default',
        Tags:
          n.severity === 'resolved'
            ? 'white_check_mark'
            : n.severity === 'warning'
              ? 'warning'
              : 'information_source',
        Click: deviceUrl,
      };
      const token = ctx.box.decrypt(ch.config.token_enc);
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: n.message,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`ntfy answered HTTP ${res.status}`);
      return;
    }
  }
}

export async function notifyChannels(ctx: Ctx, channelIds: number[], n: Notification): Promise<void> {
  if (channelIds.length === 0) return;
  const { rows } = await ctx.db.query<ChannelRow>(
    'SELECT * FROM alert_channels WHERE id = ANY($1::int[]) AND enabled',
    [channelIds],
  );
  await Promise.all(
    rows.map((ch) =>
      sendToChannel(ctx, ch, n).catch((e) =>
        ctx.log.warn({ channel: ch.name, err: (e as Error).message }, 'notification failed'),
      ),
    ),
  );
}
