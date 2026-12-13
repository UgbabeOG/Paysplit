import { Resend } from 'resend';
import { type Database } from '../db/client.ts';

export class NotificationService {
  private resend: Resend | null;

  constructor(private readonly db: Database) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    this.resend = apiKey ? new Resend(apiKey) : null;
  }

  public isEmailConfigured(): boolean {
    return Boolean(this.resend);
  }

  public async notifyUser(input: {
    userId: string;
    email: string;
    category: string;
    title: string;
    message: string;
    sendEmail?: boolean;
  }): Promise<void> {
    const MANDATORY_CATEGORIES = new Set([
      'email_verification',
      'password_reset',
      'password_changed',
      'kyc_submitted',
      'kyc_verified',
      'kyc_rejected',
      'kyc_blocked_deposit',
      'salary_received',
    ]);

    let prefAllowEmail = true;
    if (!MANDATORY_CATEGORIES.has(input.category)) {
      try {
        const prefRes = await this.db.query<{
          notification_preferences: Record<string, boolean> | null;
        }>(`SELECT notification_preferences FROM users WHERE id = $1`, [input.userId]);
        const prefs = prefRes.rows[0]?.notification_preferences;
        if (prefs) {
          if (input.category === 'split_completed') {
            prefAllowEmail = prefs.monthlySplitSummaryEmail !== false;
          } else if (
            input.category === 'upcoming_salary_reminder' ||
            input.category === 'missed_payday_notice'
          ) {
            prefAllowEmail = prefs.upcomingSalaryAlerts !== false;
          } else if (
            input.category === 'transfer_failed' ||
            input.category === 'split_partially_completed'
          ) {
            prefAllowEmail = prefs.allocationFailureAlerts !== false;
          }
        }
      } catch {
        prefAllowEmail = true;
      }
    }

    const shouldSendEmail = (input.sendEmail ?? true) && prefAllowEmail;
    let emailStatus: 'not_requested' | 'pending' | 'sent' | 'failed' | 'skipped_no_key' = 'not_requested';
    let emailProviderId = '';
    let emailError = '';

    if (shouldSendEmail) {
      if (!this.resend) {
        emailStatus = 'skipped_no_key';
      } else {
        try {
          const fromAddress = process.env.RESEND_FROM_EMAIL?.trim() || 'PaySplit <onboarding@resend.dev>';
          const { data, error } = await this.resend.emails.send({
            from: fromAddress,
            to: [input.email],
            subject: `PaySplit: ${input.title}`,
            html: `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
              <h2 style="margin:0 0 12px;font-size:20px;">${escapeHtml(input.title)}</h2>
              <p style="margin:0 0 16px;line-height:1.6;color:#334155;">${escapeHtml(input.message)}</p>
              <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;" />
              <p style="font-size:12px;color:#64748b;">Automated notification from PaySplit.</p>
            </div>`,
          });

          if (error) {
            emailStatus = 'failed';
            emailError = error.message;
          } else {
            emailStatus = 'sent';
            emailProviderId = data?.id ?? '';
          }
        } catch (err) {
          emailStatus = 'failed';
          emailError = err instanceof Error ? err.message : 'Email delivery error';
        }
      }
    }

    await this.db.query(
      `INSERT INTO notifications (user_id, category, title, message, email_status, email_provider_id, email_error)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        input.userId,
        input.category,
        input.title,
        input.message,
        emailStatus,
        emailProviderId,
        emailError,
      ],
    );
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
