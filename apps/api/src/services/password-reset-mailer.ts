import { sendEmail } from "./email.js";

export interface PasswordResetMailer {
  readonly mode: "sent" | "simulated";
  sendResetLink(recipient: string, userId: string, link: string): Promise<void>;
}

export class FakePasswordResetMailer implements PasswordResetMailer {
  readonly mode = "simulated" as const;
  readonly messages: Array<{ recipient: string; userId: string; link: string }> = [];

  async sendResetLink(recipient: string, userId: string, link: string) {
    this.messages.push({ recipient, userId, link });
  }
}

class SmtpPasswordResetMailer implements PasswordResetMailer {
  readonly mode = "sent" as const;

  async sendResetLink(recipient: string, userId: string, link: string) {
    await sendEmail({
      to: recipient,
      subject: `Password reset for ${userId}`,
      text: `Reset your Learn 2 Trades password using this 30-minute link: ${link}`,
    });
  }
}

export function createPasswordResetMailer(): PasswordResetMailer {
  return process.env.NODE_ENV === "production"
    ? new SmtpPasswordResetMailer()
    : new FakePasswordResetMailer();
}

export const passwordResetMailer = createPasswordResetMailer();
