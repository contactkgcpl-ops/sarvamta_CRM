import nodemailer from 'nodemailer';
import { prisma } from '../config/db';

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendMailInput {
  companyId: string;
  toEmail: string;
  ccEmail?: string;
  subject: string;
  htmlBody: string;
  textBody?: string;
  entityType: 'QUOTATION' | 'PROFORMA_INVOICE' | 'TEST';
  entityId?: string;
  leadId?: string;
  sentById?: string;
  attachments?: EmailAttachment[];
}

export interface UpsertEmailConfigInput {
  providerType: 'GMAIL' | 'CUSTOM_SMTP';
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser: string;
  smtpPass?: string;
  fromName: string;
  fromEmail: string;
  replyToEmail?: string;
  isActive?: boolean;
}

const PASSWORD_MASK = '••••••••••••';

/**
 * Resolves SMTP defaults when GMAIL preset is chosen while allowing explicit host/port for CUSTOM_SMTP.
 */
function resolveSmtpTransportParams(input: {
  providerType: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
}) {
  if (input.providerType === 'GMAIL') {
    return {
      host: 'smtp.gmail.com',
      port: Number(input.smtpPort) || 465,
      secure: input.smtpPort ? Number(input.smtpPort) === 465 : true
    };
  }
  const port = Number(input.smtpPort) || 587;
  const secure = input.smtpSecure !== undefined ? Boolean(input.smtpSecure) : port === 465;
  return {
    host: (input.smtpHost || '').trim(),
    port,
    secure
  };
}

export class EmailService {
  /**
   * Returns company SMTP settings with password masked.
   */
  static async getEmailConfig(companyId: string) {
    const config = await prisma.emailConfig.findUnique({
      where: { companyId }
    });

    if (!config) {
      const company = await prisma.company.findUnique({
        where: { id: companyId },
        select: { name: true, email: true }
      });
      return {
        configured: false,
        providerType: 'GMAIL' as const,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpSecure: true,
        smtpUser: company?.email || '',
        smtpPass: '',
        hasPassword: false,
        fromName: company?.name || 'Sales Team',
        fromEmail: company?.email || '',
        replyToEmail: company?.email || '',
        isActive: true,
        lastTestedAt: null
      };
    }

    return {
      ...config,
      configured: true,
      hasPassword: Boolean(config.smtpPass),
      smtpPass: config.smtpPass ? PASSWORD_MASK : ''
    };
  }

  /**
   * Saves Gmail or Custom Domain SMTP credentials for a company, keeping existing password if masked.
   */
  static async upsertEmailConfig(companyId: string, data: UpsertEmailConfigInput) {
    const providerType = data.providerType === 'CUSTOM_SMTP' ? 'CUSTOM_SMTP' : 'GMAIL';
    const { host, port, secure } = resolveSmtpTransportParams({
      providerType,
      smtpHost: data.smtpHost,
      smtpPort: data.smtpPort,
      smtpSecure: data.smtpSecure
    });

    if (!host) {
      const err: any = new Error('SMTP Host is required for Custom Domain SMTP');
      err.statusCode = 400;
      throw err;
    }
    if (!data.smtpUser?.trim() || !data.fromEmail?.trim() || !data.fromName?.trim()) {
      const err: any = new Error('SMTP Username, From Name, and From Email are required');
      err.statusCode = 400;
      throw err;
    }

    const existing = await prisma.emailConfig.findUnique({ where: { companyId } });
    const incomingPass = data.smtpPass?.trim();
    const resolvedPass =
      incomingPass && incomingPass !== PASSWORD_MASK
        ? incomingPass
        : existing?.smtpPass || '';

    if (!resolvedPass) {
      const err: any = new Error('SMTP Password / App Password is required');
      err.statusCode = 400;
      throw err;
    }

    await prisma.emailConfig.upsert({
      where: { companyId },
      create: {
        companyId,
        providerType,
        smtpHost: host,
        smtpPort: port,
        smtpSecure: secure,
        smtpUser: data.smtpUser.trim(),
        smtpPass: resolvedPass,
        fromName: data.fromName.trim(),
        fromEmail: data.fromEmail.trim(),
        replyToEmail: data.replyToEmail?.trim() || null,
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true
      },
      update: {
        providerType,
        smtpHost: host,
        smtpPort: port,
        smtpSecure: secure,
        smtpUser: data.smtpUser.trim(),
        smtpPass: resolvedPass,
        fromName: data.fromName.trim(),
        fromEmail: data.fromEmail.trim(),
        replyToEmail: data.replyToEmail?.trim() || null,
        isActive: data.isActive !== undefined ? Boolean(data.isActive) : true
      }
    });

    return this.getEmailConfig(companyId);
  }

  /**
   * Verifies SMTP connection and sends a test email to the requested recipient.
   */
  static async sendTestEmail(companyId: string, toEmail: string, sentById?: string) {
    if (!toEmail?.trim()) {
      const err: any = new Error('Recipient email is required to send a test email');
      err.statusCode = 400;
      throw err;
    }

    const result = await this.sendMail({
      companyId,
      toEmail: toEmail.trim(),
      subject: 'ERP SMTP Configuration Test',
      htmlBody: `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0;">
          <h2 style="color: #1e40af; margin-top: 0;">SMTP Configuration Verified</h2>
          <p style="color: #334155; font-size: 14px;">
            Your ERP mail server settings are working properly. You can now send Sales Quotations and Proforma Invoices directly to customers.
          </p>
        </div>
      `,
      textBody: 'Your ERP SMTP configuration is verified and working properly.',
      entityType: 'TEST',
      sentById
    });

    await prisma.emailConfig.update({
      where: { companyId },
      data: { lastTestedAt: new Date() }
    });

    return result;
  }

  /**
   * Sends an email using company SMTP configuration and logs the attempt in EmailLog.
   */
  static async sendMail(input: SendMailInput) {
    const config = await prisma.emailConfig.findUnique({
      where: { companyId: input.companyId }
    });

    if (!config || !config.isActive) {
      const err: any = new Error(
        'Email SMTP settings are not configured. Please configure Gmail or Custom Domain SMTP in System Settings first.'
      );
      err.statusCode = 400;
      throw err;
    }

    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpSecure,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass
      }
    });

    try {
      const info = await transporter.sendMail({
        from: `"${config.fromName}" <${config.fromEmail}>`,
        replyTo: config.replyToEmail || config.fromEmail,
        to: input.toEmail,
        cc: input.ccEmail?.trim() || undefined,
        subject: input.subject,
        text: input.textBody || input.subject,
        html: input.htmlBody,
        attachments: (input.attachments || []).map((att) => ({
          filename: att.filename,
          content: att.content,
          contentType: att.contentType || 'application/pdf'
        }))
      });

      const log = await prisma.emailLog.create({
        data: {
          companyId: input.companyId,
          entityType: input.entityType,
          entityId: input.entityId || null,
          leadId: input.leadId || null,
          toEmail: input.toEmail,
          ccEmail: input.ccEmail?.trim() || null,
          subject: input.subject,
          body: input.textBody || input.subject,
          status: 'SENT',
          sentById: input.sentById || null
        }
      });

      return { messageId: info.messageId, log };
    } catch (smtpError: any) {
      await prisma.emailLog.create({
        data: {
          companyId: input.companyId,
          entityType: input.entityType,
          entityId: input.entityId || null,
          leadId: input.leadId || null,
          toEmail: input.toEmail,
          ccEmail: input.ccEmail?.trim() || null,
          subject: input.subject,
          body: input.textBody || input.subject,
          status: 'FAILED',
          errorMessage: smtpError?.message || 'SMTP delivery failed',
          sentById: input.sentById || null
        }
      });

      const err: any = new Error(
        `Failed to send email via SMTP (${config.smtpHost}): ${smtpError?.message || 'Unknown SMTP error'}`
      );
      err.statusCode = 400;
      throw err;
    }
  }
}
