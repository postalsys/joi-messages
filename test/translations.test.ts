// Checks the catalogs in translations/ against the installed joi and renders real validation
// errors through the built messages. It does not pin individual strings: it checks that every
// catalog is complete and current, that each translation keeps the template variables of its
// English source, and that Joi can compile and render every template in every language.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import joi from 'joi';
import type * as JoiMessages from '../src/index.js';

type PoEntry = { msgid: string; msgstr: string[]; comments?: { reference?: string; flag?: string } };
type PoFile = { headers: Record<string, string>; translations: Record<string, Record<string, PoEntry>> };

// gettext-parser ships no type declarations, it is a devDependency used by the build
const require = createRequire(import.meta.url);
const gettextParser = require('gettext-parser') as { po: { parse(input: Buffer): PoFile } };

const packageName: string = '@postalsys/joi-messages';
const { messages } = (await import(packageName)) as typeof JoiMessages;

const translationsDir = new URL('../translations/', import.meta.url);
const translationList = JSON.parse(fs.readFileSync(new URL('translations.json', translationsDir), 'utf8')) as Record<string, string>;

const readPo = (file: string): Record<string, PoEntry> => {
    const entries = { ...gettextParser.po.parse(fs.readFileSync(new URL(file, translationsDir))).translations[''] };
    delete entries[''];
    return entries;
};

const pot = readPo('messages.pot');

// The Joi codes of the installed joi grouped by English source, the way scripts/gen-pot.js does
const joiSources = (): Map<string, string> => {
    const sources = new Map<string, string[]>();
    const anyJoi = joi as any;
    for (const type of anyJoi._types as string[]) {
        const msgs = anyJoi[type]()?._definition?.messages || {};
        for (const code of Object.keys(msgs)) {
            const source = msgs[code]?.source;
            if (source) {
                sources.set(source, [...(sources.get(source) || []), code]);
            }
        }
    }
    return new Map([...sources].map(([source, codes]) => [source, [...new Set(codes)].sort().join(' ')]));
};

// The variables a template refers to: #label, #error.message, #valids.length, :#ref, [.] and so on
const templateVariables = (template: string): string[] => [...new Set(template.match(/#[A-Za-z_][\w.]*|\[\.\]/g) || [])].sort();

test('messages.pot is current with the installed joi', () => {
    const expected = joiSources();
    assert.deepEqual(Object.keys(pot).sort(), [...expected.keys()].sort(), 'run npm run pot');
    for (const [msgid, entry] of Object.entries(pot)) {
        assert.equal(entry.comments?.reference, expected.get(msgid), msgid);
    }
});

test('translations.json lists every catalog in translations/', () => {
    const catalogs = fs
        .readdirSync(translationsDir)
        .filter(file => file.endsWith('.po'))
        .sort();
    assert.deepEqual(Object.values(translationList).sort(), catalogs);
    for (const [locale, file] of Object.entries(translationList)) {
        assert.match(locale, /^[a-z]{2}_[A-Z]{2}$/);
        assert.equal(file, `${locale.split('_')[0]}.po`);
    }
});

for (const [locale, file] of Object.entries(translationList)) {
    test(`${file} matches messages.pot and keeps every template variable`, () => {
        const catalog = readPo(file);
        const language = locale.split('_')[0];

        const header = gettextParser.po.parse(fs.readFileSync(new URL(file, translationsDir))).headers;
        assert.ok([language, locale].includes(header.Language || ''), `Language header ${header.Language}`);

        assert.deepEqual(Object.keys(catalog).sort(), Object.keys(pot).sort(), 'entries differ from messages.pot, merge it into the catalog');

        for (const [msgid, entry] of Object.entries(catalog)) {
            const translation = entry.msgstr[0] || '';
            assert.equal(entry.comments?.reference, pot[msgid]?.comments?.reference, `${msgid}: references`);
            assert.ok(translation, `${msgid}: not translated`);
            assert.doesNotMatch(entry.comments?.flag || '', /fuzzy/, `${msgid}: marked fuzzy`);
            assert.deepEqual(templateVariables(translation), templateVariables(msgid), `${msgid}: template variables`);
            // user-facing strings use a plain hyphen-minus as a dash
            assert.doesNotMatch(translation, /[\u2013\u2014]/, `${msgid}: en or em dash`);
        }
    });
}

test('every template compiles in Joi', async () => {
    const result = await messages();
    for (const [language, templates] of Object.entries(result)) {
        assert.doesNotThrow(() => joi.any().prefs({ messages: { [language]: templates } }), language);
    }
});

// Validation failures that exercise the template features the catalogs use: plain variables,
// if() with nested branches, msg(), template literals, the value reference {:[.]} and the peer
// labels of object dependencies. Each label is unique so the rendered message can be checked for it.
const failures: { code: string; schema: joi.Schema; value: unknown; labels: string[] }[] = [
    { code: 'any.required', schema: joi.object({ accountId: joi.string().required() }), value: {}, labels: ['accountId'] },
    { code: 'object.unknown', schema: joi.object({}), value: { extraKey: 1 }, labels: ['extraKey'] },
    { code: 'string.base', schema: joi.object({ subject: joi.string() }), value: { subject: 1 }, labels: ['subject'] },
    { code: 'string.max', schema: joi.object({ name: joi.string().max(3) }), value: { name: 'abcd' }, labels: ['name'] },
    { code: 'number.min', schema: joi.object({ port: joi.number().min(10) }), value: { port: 1 }, labels: ['port'] },
    // counts, which some catalogs inflect with if() and others phrase so no plural is needed
    { code: 'array.min', schema: joi.object({ items: joi.array().min(2) }), value: { items: [] }, labels: ['items', '2'] },
    { code: 'object.max', schema: joi.object({ meta: joi.object().max(1) }), value: { meta: { a: 1, b: 2 } }, labels: ['meta', '1'] },
    { code: 'binary.max', schema: joi.object({ data: joi.binary().max(1) }), value: { data: Buffer.from('ab') }, labels: ['data', '1'] },
    { code: 'any.only', schema: joi.object({ mode: joi.valid('a') }), value: { mode: 'b' }, labels: ['mode'] },
    { code: 'any.only', schema: joi.object({ state: joi.valid('a', 'b') }), value: { state: 'c' }, labels: ['state'] },
    {
        code: 'array.sort',
        schema: joi.object({ list: joi.array().sort({ order: 'descending' }).prefs({ convert: false }) }),
        value: { list: [1, 2] },
        labels: ['list']
    },
    { code: 'string.ip', schema: joi.object({ host: joi.string().ip({ cidr: 'required' }) }), value: { host: 'x' }, labels: ['host'] },
    { code: 'date.format', schema: joi.object({ since: joi.date().iso() }), value: { since: 'x' }, labels: ['since'] },
    {
        code: 'object.assert',
        schema: joi.object({ low: joi.number(), high: joi.number() }).assert('.high', joi.number().greater(joi.ref('low'))),
        value: { low: 2, high: 1 },
        labels: ['high']
    },
    { code: 'string.pattern.base', schema: joi.object({ code: joi.string().pattern(/^\d+$/) }), value: { code: 'abc' }, labels: ['code', 'abc'] },
    { code: 'object.with', schema: joi.object({ user: joi.string(), pass: joi.string() }).with('user', 'pass'), value: { user: 'u' }, labels: ['user', 'pass'] }
];

test('validation errors render in every language', async () => {
    const result = await messages();
    for (const language of Object.keys(result)) {
        for (const { code, schema, value, labels } of failures) {
            const options = { messages: result, errors: { language } };
            const error = schema.validate(value, options).error;
            const english = schema.validate(value).error;
            const where = `${language}: ${code}`;

            assert.equal(error?.details[0]?.type, code, where);
            const message = error.message;
            for (const label of labels) {
                assert.ok(message.includes(label), `${where}: "${label}" missing from ${message}`);
            }
            assert.doesNotMatch(message, /[{}]|undefined/, `${where}: unrendered template in ${message}`);
            // en.po edits some of Joi's own English, so only the other languages are compared to it
            if (language !== 'en') {
                assert.notEqual(message, english?.message, `${where}: rendered in English`);
            }
        }
    }
});
