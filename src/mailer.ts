/** Email From donotreply@ through the Gmail API (the Dashboard's service account, domain-wide delegation, gmail.send). */
import { JWT } from 'google-auth-library';
import { randomUUID } from 'crypto';

export interface Mail { to: string; subject: string; text: string; html: string }
export interface MailPort { send(m: Mail): Promise<{ ok: boolean; error?: string; id?: string }> }

const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=');
const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function buildMime(from: string, name: string, m: Mail, boundary = 'suga_' + randomUUID().replace(/-/g, '')): string {
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  return ['From: ' + header(name) + ' <' + from + '>', 'To: ' + m.to, 'Subject: ' + header(m.subject), 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"', '', '--' + boundary, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(m.text),
    '--' + boundary, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(m.html), '--' + boundary + '--', ''].join('\r\n');
}

export class GmailMailer implements MailPort {
  private jwt: JWT | null = null;
  constructor(private from: string, serviceAccountJson: string, private name = 'APS Agent Suga',
    private fetchImpl: (u: string, i: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json?: () => Promise<any> }> = fetch as never) {
    try { const k = JSON.parse(serviceAccountJson); if (k && k.client_email && k.private_key) this.jwt = new JWT({ email: k.client_email, key: k.private_key, scopes: ['https://www.googleapis.com/auth/gmail.send'], subject: from }); } catch { this.jwt = null; }
  }
  async send(m: Mail): Promise<{ ok: boolean; error?: string; id?: string }> {
    if (!this.jwt) return { ok: false, error: 'GOOGLE_NOT_CONFIGURED' };
    try {
      const { token } = await this.jwt.getAccessToken();
      if (!token) return { ok: false, error: 'GOOGLE_AUTH_FAILED' };
      const res = await this.fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: b64url(buildMime(this.from, this.name, m)) }) });
      if (res.status < 200 || res.status >= 300) return { ok: false, error: 'Gmail API HTTP ' + res.status };
      // v0.6.0: Gmail's message id (search for it in the Admin console e-mail log / the sender's Sent folder when a mail does not arrive)
      let id = ''; try { const j = res.json ? await res.json() : null; id = j && typeof j.id === 'string' ? j.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 40) : ''; } catch { id = ''; }
      return id ? { ok: true, id } : { ok: true };
    } catch (e) { return { ok: false, error: (String((e as Error).message || e).match(/^[A-Za-z_ ]{3,40}/) || ['error'])[0] }; }
  }
}

/** v0.6.0: production without GOOGLE_SERVICE_ACCOUNT_JSON — every send FAILS (it used to fall back to the test mailer, which kept the
 *  e-mail in memory and answered "sent", so Ask Suga said "I sent a code" when nothing left). */
export class NoMailer implements MailPort {
  async send(): Promise<{ ok: boolean; error?: string; id?: string }> { return { ok: false, error: 'MAIL_NOT_CONFIGURED' }; }
}

export class MemoryMailer implements MailPort {
  sent: Mail[] = [];
  constructor(private fail = false) {}
  async send(m: Mail): Promise<{ ok: boolean; error?: string; id?: string }> { if (this.fail) return { ok: false, error: 'Gmail API HTTP 500' }; this.sent.push(m); return { ok: true, id: 'm' + this.sent.length }; }
}
