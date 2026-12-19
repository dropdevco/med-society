// Send one test alert through GHL and say what became of it, without starting the demo.
// It only ever sends to the test recipient: with none set for that kind, it sends nothing.
//
//   cd messaging/api
//   npm run alert-test -- email     one e-mail alert to MESSAGING_ALERTS_TEST_EMAIL
//   npm run alert-test -- phone     one WhatsApp alert to MESSAGING_ALERTS_TEST_PHONE
//
// Settings come from messaging/api/.env.local and, for the GHL token, the site's
// .env.local (see config.ts). Nothing it prints names the recipient or the token.
import { ghlSender, type AlertSender } from './alert-sender.js';
import type { Channel } from './alerts.js';
import { loadConfig, loadLocalEnv, type Config } from './config.js';

export type TestOutcome = { sent: boolean; lines: string[] };

/**
 * Try one alert of this kind. `make` builds the sender (GHL's, or a stand-in in tests).
 * Refuses, without asking GHL anything, unless sending is on and a test recipient is set.
 */
export async function testAlert(
    alerts: Config['alerts'], channel: Channel,
    make: (alerts: NonNullable<Config['alerts']>) => AlertSender,
): Promise<TestOutcome> {
    if (!alerts) return { sent: false, lines: ['Sending is off. Set MESSAGING_ALERTS_SEND=on in messaging/api/.env.local.'] };
    const recipient = channel === 'email' ? alerts.testEmail : alerts.testPhone;
    const setting = channel === 'email' ? 'MESSAGING_ALERTS_TEST_EMAIL' : 'MESSAGING_ALERTS_TEST_PHONE';
    if (!recipient) return { sent: false, lines: [`No test recipient for ${channel} alerts. Set ${setting}: this command never sends anywhere else.`] };
    if (channel === 'phone' && !alerts.whatsappTemplate) {
        return { sent: false, lines: ['No WhatsApp template yet. Set MESSAGING_ALERTS_WHATSAPP_TEMPLATE to GHL\'s id of the approved template.'] };
    }
    // The alert's own destination is a placeholder: with a test recipient set, the sender never uses it.
    const result = await make(alerts).deliver({ id: 'test', channel, to: recipient, reason: 'patient_wrote', threadId: '' });
    if (result.ok) return { sent: true, lines: [`GHL accepted the ${channel === 'email' ? 'e-mail' : 'WhatsApp'} alert for the test recipient. Check that it arrived.`] };
    const hints: Record<string, string> = {
        ghl_contact_401: 'GHL did not accept the token (GHL_PIT_MEDSOCIETY). It may have been rotated.',
        ghl_send_401: 'The token may lack the permission to send messages (conversations/message.write).',
        ghl_unreachable: 'GHL could not be reached. Check the connection and try again.',
    };
    return {
        sent: false,
        lines: [
            `Not sent: ${result.error}.`,
            ...(hints[result.error] ? [hints[result.error]!] : []),
            ...(result.detail ? [`GHL said: ${result.detail}`] : []),
        ],
    };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const channel = process.argv[2];
    if (channel !== 'email' && channel !== 'phone') {
        console.error('Say which kind to test: npm run alert-test -- email   or   npm run alert-test -- phone');
        process.exit(2);
    }
    loadLocalEnv('.env.local');
    loadLocalEnv('../../.env.local', ['GHL_PIT_MEDSOCIETY', 'GHL_LOCATION_MEDSOCIETY']);
    // The demo switch only matters to the server; this command needs no sign-ins at all.
    const config = loadConfig({ ...process.env, MESSAGING_DEMO: '1' });
    const out = await testAlert(config.alerts, channel, (a) => ghlSender({
        token: a.ghlToken, locationId: a.ghlLocation, siteUrl: a.siteUrl, demo: true,
        testEmail: a.testEmail, testPhone: a.testPhone, whatsappTemplate: a.whatsappTemplate,
    }));
    for (const line of out.lines) console.log(line);
    process.exit(out.sent ? 0 : 1);
}
