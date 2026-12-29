const assert = require('node:assert/strict');
const { test } = require('node:test');
const { simpleParser } = require('mailparser');

const roomId = '!test:example.test';
const target = 'room@example.test';
process.env.NODE_CONFIG = JSON.stringify({
    mail: { enabled: false },
    customMailTargets: { [target]: [roomId] },
    roomConfigs: { [roomId]: { allowFromAnyone: false, allowedSenders: ['allowed@example.test', 'blocked@example.test'], blockedSenders: ['blocked@example.test'], skipDatabase: true } },
});
const { EmailProcessor } = require('../lib/EmailProcessor');

function fixture() {
    const sent = [];
    const queried = [];
    const bot = {
        async sendMessage(message, room) {
            sent.push({ message, room });
            return { statusCode: 200, retryAfterMs: 0 };
        },
        async sendAttachment() { assert.fail('Unexpected attachment'); },
    };
    const db = {
        async doesMessageExist(id) { queried.push(id); return false; },
        async writeMessage() { assert.fail('Unexpected database write'); },
    };
    const processor = new EmailProcessor(bot, db);
    processor.waittime = 0;
    return { processor, sent, queried };
}

function mail(from) {
    return {
        messageId: '<synthetic@example.test>',
        to: { value: [{ address: target, name: '' }] },
        from,
        headers: {},
        subject: 'Synthetic test',
        text: 'Hello',
        date: new Date(0),
    };
}

for (const [name, from] of [
    ['absent From header', undefined],
    ['missing address value', {}],
    ['empty address list', { value: [] }],
    ['missing address', { value: [{ name: 'Unknown' }] }],
    ['blank address', { value: [{ address: '   ' }] }],
    ['non-string address', { value: [{ address: 123 }] }],
    ['invalid address list', { value: {} }],
    ['malformed secondary address', { value: [{ address: 'allowed@example.test' }, null] }],
]) {
    test(`skips ${name} without querying or forwarding`, async () => {
        const { processor, sent, queried } = fixture();
        await processor.processMessage({ ...mail(from), messageId: undefined });
        assert.deepEqual(sent, []);
        assert.deepEqual(queried, []);
    });
}

test('a real parsed message without a From header is skipped', async () => {
    const { processor, sent, queried } = fixture();
    const parsed = await simpleParser(`To: ${target}\r\nSubject: Synthetic test\r\n\r\nHello`);
    assert.equal(parsed.from, undefined);
    await processor.processMessage(parsed);
    assert.deepEqual(sent, []);
    assert.deepEqual(queried, []);
});

test('valid allowed sender continues to be forwarded with its original identity', async () => {
    const { processor, sent } = fixture();
    await processor.processMessage(mail({ value: [{ address: 'ALLOWED@example.test', name: 'Test Name' }] }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].room, roomId);
    assert.equal(sent[0].message.from_email, 'ALLOWED@example.test');
    assert.equal(sent[0].message.from_name, 'Test Name');
});

test('blocked and unlisted senders still cannot be forwarded', async () => {
    const { processor, sent } = fixture();
    await processor.processMessage(mail({ value: [{ address: 'BLOCKED@example.test' }] }));
    await processor.processMessage(mail({ value: [{ address: 'unknown@example.test' }] }));
    await processor.processMessage(mail({ value: [{ address: 'allowed@example.test' }, { address: 'blocked@example.test' }] }));
    assert.deepEqual(sent, []);
});
