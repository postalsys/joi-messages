# Joi validation message translation review

Review the translations of Joi validation error messages in this repository, fix what is wrong or awkward by editing the catalogs, and return the required JSON result. This is an unattended job started by the repository owner. Do not ask questions; resolve routine choices yourself and report anything you could not resolve under `unresolved`.

## What these strings are

This package (`@postalsys/joi-messages`) ships translations of the error messages of [Joi](https://joi.dev), the JavaScript schema validation library. Every message is a Joi error template. EmailEngine, an email API server, passes them to Joi as `messages` with `errors.language` set to the request locale, so they are shown to API clients and to administrators in the web UI when a request or form value fails validation. Typical output: `"accountId" is required`, `"port" must be greater than or equal to 1`.

- `translations/messages.pot` is generated from the installed Joi. Each entry's `msgid` is the English Joi template, and its reference comment (`#: any.unknown object.unknown`) lists the Joi error codes that use it. Several codes share one English message.
- `translations/<language>.po` holds one language. `msgstr` is the translation. `en.po` is not a translation: it is a copy edit of Joi's own English, used instead of Joi's defaults. Review its English for clarity and correctness too, but keep it close to Joi's meaning.
- The job context below lists the languages to review.

To understand a message, use the Joi error code: its prefix is the schema type (`string`, `number`, `array`, `object`, `date`, `binary`, `alternatives`, `any`, `function`, `link`, `symbol`, `boolean`) and the rest names the rule. The Joi source in `node_modules/joi/lib/types/*.js` and `node_modules/joi/lib/base.js` shows exactly when each code is raised and what its context variables hold; read it whenever the meaning is not obvious (for example `array.sparse`, `array.hasKnown`, `object.oxor`, `object.nand`, `object.rename.*`, `link.depth`, `string.hexAlign`, `any.ref`). `node_modules/joi/lib/template.js` documents the template syntax.

## Template syntax (must survive translation)

- `{{#var}}` renders a context variable escaped and wrapped, `{#var}` renders it raw. `{{:#var}}` and `{:#var}` render it as a label-like value. `{:[.]}` and `{[.]}` render the validated value itself. Keep the same variables with the same brace style.
- `#label` is the key path or custom label of the failing value, rendered with double quotes, for example `"accountId"`, `"addresses[0]"` or `"value"`. It can stand anywhere in the sentence. Never inflect or attach case endings to a placeholder: rephrase around it instead (for example with a noun such as "field" or "key" that carries the case).
- `#limit`, `#n`, `#multiple` and similar are numbers. If the language needs a different form for 1, use a Joi expression such as `{if(#limit == 1, "item", "items")}`, or a phrasing that needs no plural.
- `#valids`, `#types`, `#peersWithLabels`, `#presentWithLabels`, `#missingWithLabels`, `#knownMisses` and `#map` are lists, rendered like `[a, b]` or `"a", "b"`.
- Some variables carry English words from Joi: `#order` is `ascending` or `descending`, `#cidr` is `required`, `optional` or `forbidden`. Translate those with nested `if()` expressions, as several catalogs already do, and keep the raw variable as the last fallback.
- Expressions inside single braces are Joi formulas: `{if(cond, a, b)}`, `{msg("date.format." + #format) || #format}` (which renders another message from the catalog), and JavaScript-style template literals in backticks inside `object.assert`. Keep their structure balanced and valid; only translate the quoted literal text.
- Text such as `#error.message` and `#reason` is supplied by application code, usually in English. Phrase the sentence so it reads acceptably around it.

## Review criteria

- Accurate meaning in the validation context above. A message describes why a value was rejected.
- Natural, grammatical, concise wording, neutral technical register, the way a well-localized developer tool would say it. Use the established terms of the language for array, object, key, string, integer, boolean, URI, hostname and so on, and use them consistently across the whole catalog.
- Use a plain hyphen-minus (`-`) for dashes and ranges, never an en dash or em dash.
- Keep technical names untranslated: Joi, JavaScript, RegExp, ISO 8601, Base64, URI, CIDR, GUID, IP, Unicode form names.
- Keep good wording. Change a string only when the change is a real improvement, and keep the catalog consistent with itself.

## Rules

- Edit only `msgstr` values in the `translations/<language>.po` files of the languages under review. Never change `msgid`, reference or translator comments, the header, `messages.pot`, `translations.json`, the `.mo` files, code, tests or this prompt. Keep the `.po` syntax valid (escape `"` as `\"`; long strings may be wrapped across quoted lines).
- Do not run git commands that change anything (no add, commit, stash, checkout, reset). Do not push, publish or contact anyone. The runner verifies and regenerates the `.mo` files itself.
- You may run `npm run build` and `node --import tsx --test test/translations.test.ts` to check your edits: the test checks that every catalog matches the POT, keeps the template variables of each English source, compiles in Joi and renders real validation errors. Fix whatever it reports.
- Review each language independently. If you can run parallel subagents, give each one a disjoint set of language files.

## Result

Return the JSON result required by the output schema. `changes` lists every `msgstr` you changed: the language, the Joi codes of the entry, the previous and the new text, and a short reason. `status` is `complete` only if every listed language was reviewed in full and the test passes; otherwise return `blocked` and explain in `unresolved`.
