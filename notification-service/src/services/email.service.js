import { config } from '../config/config.js';
import logger from '../config/logger.js';
import { AppError, BadRequestError } from '../utils/error.js';

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';
const BREVO_TIMEOUT_MS = 10000;

const escapeHtml = (value) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

const buildEmailHtmlTemplate = ({ name, otp, ttlMinutes, title, heading, message, footerNote }) => {
    const safeName = escapeHtml(name || 'User');
    const safeTitle = escapeHtml(title);
    const safeHeading = escapeHtml(heading);
    const safeMessage = escapeHtml(message);

    const otpSection = otp
        ? `
              <div style="margin:24px 0;padding:16px;background:#eff6ff;border:1px dashed #1d4ed8;border-radius:6px;text-align:center;">
                <span style="font-size:30px;font-weight:bold;letter-spacing:6px;color:#1e3a8a;">${escapeHtml(otp)}</span>
              </div>
              <p style="margin:0 0 12px;font-size:13px;color:#4b5563;">
                This OTP is valid for <strong>${escapeHtml(ttlMinutes)} minutes</strong>. Do not share it with anyone.
              </p>`
        : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
          <tr>
            <td style="background:#1d4ed8;padding:20px 28px;color:#ffffff;font-size:20px;font-weight:bold;">
              ${escapeHtml(config.brevo.fromName)}
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h2 style="margin:0 0 12px;font-size:20px;color:#111827;">${safeHeading}</h2>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.5;">Hi ${safeName},</p>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.5;">${safeMessage}</p>${otpSection}
              <p style="margin:0;font-size:13px;color:#6b7280;">
                ${escapeHtml(footerNote)}
              </p>
            </td>
          </tr>
          <tr>
            <td style="background:#f9fafb;padding:16px 28px;font-size:12px;color:#9ca3af;text-align:center;">
              &copy; ${new Date().getFullYear()} ${escapeHtml(config.brevo.fromName)}. All rights reserved.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

export const getOtpTemplate = (otpOrOptions, ttlMinutes = config.otp.expiryMinutes) => {
    const { otp, ttl, name } =
        typeof otpOrOptions === 'object' && otpOrOptions !== null
            ? {
                  otp: otpOrOptions.otp,
                  ttl: otpOrOptions.ttlMinutes ?? config.otp.expiryMinutes,
                  name: otpOrOptions.name,
              }
            : { otp: otpOrOptions, ttl: ttlMinutes, name: undefined };

    const message = 'Use the following one-time password (OTP) to complete your request:';
    const subject = 'Your verification code';

    return {
        subject,
        text: `Hi ${name || 'User'}, ${message} Your OTP is: ${otp}. It expires in ${ttl} minutes.`,
        html: buildEmailHtmlTemplate({
            name,
            otp,
            ttlMinutes: ttl,
            title: subject,
            heading: 'Your Verification Code',
            message,
            footerNote: 'If you did not request this email, you can safely ignore it.',
        }),
    };
};

export const getWelcomeTemplate = (nameOrOptions) => {
    const firstName =
        typeof nameOrOptions === 'object' && nameOrOptions !== null
            ? nameOrOptions.firstName || nameOrOptions.name
            : nameOrOptions;

    const message =
        'Your email address has been verified successfully and your account is now active.';
    const subject = 'Welcome!';

    return {
        subject,
        text: `Hi ${firstName || 'User'}, welcome aboard. ${message}`,
        html: buildEmailHtmlTemplate({
            name: firstName,
            title: subject,
            heading: 'Welcome Aboard!',
            message,
            footerNote: 'Thank you for verifying your email address.',
        }),
    };
};

export const sendEmail = async ({ to, name, subject, html, text }) => {
    if (!to || !subject || !html) {
        throw new BadRequestError('Recipient email, subject, and HTML content are required');
    }

    const mailPayload = {
        sender: {
            email: config.brevo.fromEmail,
            name: config.brevo.fromName,
        },
        to: [name ? { email: to, name } : { email: to }],
        subject,
        htmlContent: html,
        ...(text && { textContent: text }),
    };

    try {
        const response = await fetch(BREVO_API_URL, {
            method: 'POST',
            headers: {
                'api-key': config.brevo.apiKey,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            body: JSON.stringify(mailPayload),
            signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
        });

        if (!response.ok) {
            const errorBody = await response.json().catch(() => null);
            const brevoMessage = errorBody?.message || `HTTP ${response.status}`;
            throw new Error(brevoMessage);
        }

        const result = await response.json().catch(() => null);
        logger.info(`Email sent to ${to} (${subject}) messageId=${result?.messageId ?? 'n/a'}`);
        return result;
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(`Failed to send email to ${to}: ${err.message}`);
        throw new AppError(`Failed to send email: ${err.message}`, 502);
    }
};

export const sendOtpEmail = async ({
    to,
    email,
    name,
    otp,
    ttlMinutes = config.otp.expiryMinutes,
}) => {
    const recipient = to || email;
    if (!recipient || !otp) {
        throw new BadRequestError('Recipient email and OTP are required');
    }

    const template = getOtpTemplate({ name, otp, ttlMinutes });
    return sendEmail({ to: recipient, name, ...template });
};

export const sendWelcomeEmail = async ({ to, email, name, firstName }) => {
    const recipient = to || email;
    if (!recipient) {
        throw new BadRequestError('Recipient email is required');
    }

    const template = getWelcomeTemplate({ name: name || firstName });
    return sendEmail({ to: recipient, name: name || firstName, ...template });
};
