import { sendEmail } from "./email.js";

export type RegistrationEmailDelivery = "sent" | "simulated";

export interface RegistrationMailer {
  readonly mode: RegistrationEmailDelivery;
  sendUserId(recipient: string, userId: string): Promise<void>;
}

export class FakeRegistrationMailer implements RegistrationMailer {
  readonly mode = "simulated" as const;
  readonly messages: Array<{ recipient: string; userId: string }> = [];

  async sendUserId(recipient: string, userId: string) {
    this.messages.push({ recipient, userId });
  }
}

class SmtpRegistrationMailer implements RegistrationMailer {
  readonly mode = "sent" as const;

  async sendUserId(recipient: string, userId: string) {
    await sendEmail({
      to: recipient,
      subject: "Your Learn 2 Trades User ID",
      text: `Your Learn 2 Trades User ID is ${userId}. Keep it safe for account access.`,
    });
  }
}

export function createRegistrationMailer(): RegistrationMailer {
  return process.env.NODE_ENV === "production"
    ? new SmtpRegistrationMailer()
    : new FakeRegistrationMailer();
}

export const registrationMailer = createRegistrationMailer();
