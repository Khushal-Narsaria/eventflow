import nodemailer from 'nodemailer';
import { env } from '@eventflow/api/config/env.js';
import { logger } from '../logger.js';

// SMTP when configured; otherwise a JSON transport that records the message locally (dev/test).
const transport = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : nodemailer.createTransport({ jsonTransport: true });

export const sentMail = []; // inspected by worker tests

export async function sendMail({ to, subject, text, dedupeKey }) {
  const info = await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, headers: { 'X-Dedupe-Key': dedupeKey } });
  sentMail.push({ to, subject, dedupeKey });
  logger.info({ dedupe_key: dedupeKey, subject, message_id: info.messageId }, 'mail sent');
  return info;
}
