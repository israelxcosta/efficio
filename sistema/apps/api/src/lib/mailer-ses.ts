import { oneLine, safeReplyTo, type Mailer } from './mailer';

export async function createSesMailer(options: { from: string; region?: string }): Promise<Mailer> {
  const { SESv2Client, SendEmailCommand } = await import('@aws-sdk/client-sesv2');
  const client = new SESv2Client(options.region ? { region: options.region } : {});
  return {
    name: 'ses',
    delivers: true,
    async send(message) {
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: options.from,
          Destination: { ToAddresses: [message.to] },
          ...(safeReplyTo(message.replyTo) ? { ReplyToAddresses: [safeReplyTo(message.replyTo)!] } : {}),
          Content: {
            Simple: {
              Subject: { Data: oneLine(message.subject), Charset: 'UTF-8' },
              Body: { Text: { Data: message.text, Charset: 'UTF-8' }, ...(message.html ? { Html: { Data: message.html, Charset: 'UTF-8' } } : {}) },
            },
          },
        }),
      );
    },
  };
}
