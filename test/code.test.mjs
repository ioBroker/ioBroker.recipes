import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import { orphanCodeFiles, readRecipes } from '../lib/catalog.mjs';
import { checkCode } from '../lib/code.mjs';
import { checkCatalog, checkRecipe } from '../lib/check.mjs';
import { jsNumber, jsString, renderPlaced, renderTemplate } from '../lib/template.mjs';

const lamp = (id, type = 'light', states = { SET: `${id}.SET` }) => ({ id, name: id, type, states });
const js = { format: 'js' };

describe('{{name}} in code', () => {
    it('puts in one complete JavaScript value for every type', () => {
        const inputs = {
            n: { type: 'number' },
            d: { type: 'duration' },
            b: { type: 'boolean' },
            f: { type: 'boolean' },
            s: { type: 'string' },
            t: { type: 'time' },
            o: { type: 'select', options: [] },
            st: { type: 'state' },
            dev: { type: 'device', deviceType: 'light' },
            list: { type: 'device', deviceType: 'light', multiple: true },
        };
        const values = {
            n: 1.5,
            d: 120,
            b: true,
            f: false,
            s: 'hi',
            t: '07:05',
            o: 'eco',
            st: 'a.0.b',
            dev: lamp('hm.0.l1'),
            list: [lamp('a'), lamp('b')],
        };
        const out = renderTemplate(
            '{{n}}|{{d}}|{{b}}|{{f}}|{{s}}|{{t}}|{{t.hour}}|{{t.minute}}|{{o}}|{{st}}|{{dev}}|{{dev.SET}}|{{dev.type}}|{{list.count}}|{{#each list}}{{@index}}{{/each}}',
            inputs,
            values,
            js,
        );
        assert.equal(out, '1.5|120|true|false|"hi"|"07:05"|7|5|"eco"|"a.0.b"|"hm.0.l1"|"hm.0.l1.SET"|"light"|2|01');
    });

    it('puts a negative number in parentheses', () => {
        const inputs = { n: { type: 'number' } };
        assert.equal(renderTemplate('x -{{n}}', inputs, { n: -5 }, js), 'x -(-5)');
        assert.equal(jsNumber(-0), '(0)');
        assert.throws(() => jsNumber(Number.NaN), /is no number/);
    });

    it('escapes a text so that it stays one string, also in a comment or a template literal', () => {
        // a backslash; escapes like "backslash u 2028" are built with it, to keep this file plain ASCII
        const BS = String.fromCharCode(92);
        const separator = String.fromCharCode(0x2028);
        assert.equal(jsString(`a"b\\c\nd'e`), String.raw`"a\"b\\c\nd'e"`);
        assert.equal(jsString(`x${separator}y`), `"x${BS}u2028y"`);
        assert.equal(jsString('`${evil}`'), `"${BS}u0060${BS}u0024{evil}${BS}u0060"`);
        assert.equal(jsString('end */ of comment'), String.raw`"end *\/ of comment"`);
        // what it means in JavaScript is the text again
        for (const text of [`a"b\\c\nd'e`, `x${separator}y`, '`${evil}`', 'end */ of comment']) {
            assert.equal(new Function(`return ${jsString(text)};`)(), text);
        }
    });

    it('compares in conditions the text of the value, without quotes', () => {
        const inputs = { dev: { type: 'device', deviceType: ['light', 'dimmer'] }, b: { type: 'boolean' } };
        const template = '{{#if dev.type == "dimmer"}}dim{{else}}switch{{/if}} {{#if b}}yes{{/if}}';
        assert.equal(renderTemplate(template, inputs, { dev: lamp('l', 'dimmer'), b: true }, js), 'dim yes');
    });

    it('does not link repeated parts into Blockly statements', () => {
        const inputs = { list: { type: 'device', deviceType: 'light', multiple: true } };
        const out = renderTemplate('[{{#each list}}<block type="a"></block>{{/each}}]', inputs, { list: [lamp('a'), lamp('b')] }, js);
        assert.equal(out, '[<block type="a"></block><block type="a"></block>]');
    });

    it('tells where each value went', () => {
        const inputs = { s: { type: 'string' }, list: { type: 'state', multiple: true } };
        const template = 'const s = {{s}};\nconst l = [{{#each list}}{{list}}, {{/each}}];';
        const { text, places } = renderPlaced(template, inputs, { s: 'x', list: ['a.0.b', 'c.0.d'] });
        assert.equal(text, 'const s = "x";\nconst l = ["a.0.b", "c.0.d", ];');
        assert.deepEqual(
            places.map(place => text.slice(place.start, place.end)),
            ['"x"', '"a.0.b"', '"c.0.d"'],
        );
        assert.deepEqual(places.map(place => place.kind), ['string', 'string', 'string']);
    });
});

describe('checkCode', () => {
    const inputs = { s: { type: 'string' }, n: { type: 'number' }, b: { type: 'boolean' } };
    const values = { s: 'text', n: -3, b: true };
    const check = (template, kind = 'javascript') => {
        const { text, places } = renderPlaced(template, inputs, values);
        return checkCode(text, kind, places);
    };

    it('accepts placeholders as values, and in comments', () => {
        const result = check(
            [
                '// the text: {{s}}',
                '/* the number: {{n}} */',
                '/** JSDoc: {{s}} */',
                'const s = {{s}};',
                'const n = 10 - {{n}};',
                'const list = [{{s}}, {{n}}, {{b}}];',
                'log(`${ {{s}} } done`);',
                'if ({{b}}) { log({{s}}.length); }',
            ].join('\n'),
        );
        assert.deepEqual(result, { syntax: [], misplaced: [] });
    });

    it('allows await and return at the top of JavaScript, as the adapter runs it in an async function', () => {
        assert.deepEqual(check('const s = await getStateAsync({{s}});\nif (!s) {\n    return;\n}').syntax, []);
    });

    it('accepts TypeScript', () => {
        const result = check('interface Item { id: string }\nconst item: Item = { id: {{s}} };\nconst n: number = {{n}};', 'typescript');
        assert.deepEqual(result, { syntax: [], misplaced: [] });
    });

    it('reports a syntax error with the line of the filled-in code', () => {
        const { syntax } = check('const a = 1;\nconst b = ;\n');
        assert.equal(syntax.length, 1);
        assert.equal(syntax[0].line, 2);
        assert.equal(syntax[0].text, 'const b = ;');
        assert.match(syntax[0].message, /Expression expected/);
    });

    it('finds a placeholder in quotes or in a template literal', () => {
        const quoted = check("const id = '{{s}}';\nconst t = `a {{s}} b`;");
        assert.deepEqual(quoted, {
            syntax: [],
            misplaced: [
                { node: quoted.misplaced[0].node, where: 'string' },
                { node: quoted.misplaced[1].node, where: 'string' },
            ],
        });
        // "x"text"" is no valid code; the reason is told as well
        const doubled = check('const u = "x{{s}}";');
        assert.ok(doubled.syntax.length);
        assert.deepEqual(doubled.misplaced.map(item => item.where), ['string']);
    });

    it('finds a placeholder that is part of a name', () => {
        const { syntax, misplaced } = check('const n{{n}} = 1;');
        assert.ok(syntax.length || misplaced.length, 'either the syntax or the place is wrong');
    });
});

/** A small valid JavaScript recipe */
function codeRecipe(change = r => r) {
    const base = {
        id: 'code-recipe',
        version: '1.0.0',
        title: { en: 'Code', de: 'Code' },
        description: { en: 'A test', de: 'Ein Test' },
        author: 'someone',
        minJavascript: '10.7.0',
        inputs: {
            light: { type: 'device', deviceType: ['light', 'dimmer'], multiple: true, title: { en: 'Lights', de: 'Lampen' } },
            delay: { type: 'duration', default: 60 },
            text: { type: 'string', default: 'off' },
        },
        javascript: [
            '// switches the lights off after a while',
            'const lights = [',
            '{{#each light}}    {{light.SET}},',
            '{{/each}}];',
            'setTimeout(() => {',
            '    for (const id of lights) {',
            '        setState(id, false);',
            '    }',
            '    log({{text}});',
            '}, {{delay}} * 1000);',
            '',
        ].join('\n'),
    };
    const copy = structuredClone(base);
    change(copy);
    return copy;
}

const errorsOf = (r, options = {}) =>
    checkRecipe(r, { fileId: r.id, ...options }).map(error => `${error.path}: ${error.message}`);

function expectError(r, pattern, options) {
    const errors = errorsOf(r, options);
    assert.ok(
        errors.some(error => pattern.test(error)),
        `expected an error like ${pattern}, got:\n${errors.join('\n') || '(none)'}`,
    );
}

describe('JavaScript and TypeScript recipes', () => {
    it('a valid one has no errors', () => {
        assert.deepEqual(errorsOf(codeRecipe()), []);
        assert.deepEqual(
            errorsOf(
                codeRecipe(r => {
                    r.typescript = r.javascript.replace('const lights = [', 'const lights: string[] = [');
                    delete r.javascript;
                }),
            ),
            [],
        );
    });

    it('needs a version of the adapter that applies them', () => {
        expectError(
            codeRecipe(r => void (r.minJavascript = '10.6.4')),
            /^minJavascript: a JavaScript recipe needs at least 10\.7\.0: older versions of ioBroker\.javascript only apply Blockly recipes$/,
        );
    });

    it('has exactly one script', () => {
        expectError(
            codeRecipe(r => void delete r.javascript),
            /^recipe: the recipe has no script: the property "blockly", or the code in recipes\/code-recipe\.js or recipes\/code-recipe\.ts$/,
        );
        expectError(codeRecipe(r => void (r.typescript = 'log(1);')), /^recipe: a recipe has one script only, this one has javascript and typescript$/);
    });

    it('names the code file and the line of a placeholder', () => {
        expectError(
            codeRecipe(r => void (r.javascript = r.javascript.replace('{{delay}}', '{{dealy}}'))),
            /^recipes\/code-recipe\.js, line 10: \{\{dealy\}\}: there is no input "dealy" \(did you mean "delay"\?\)$/,
            { codeFile: 'recipes/code-recipe.js' },
        );
        expectError(
            codeRecipe(r => void (r.javascript = r.javascript.replace('{{delay}}', '60'))),
            /^inputs\.delay: the input is not used in the code, there is no \{\{delay\}\}$/,
        );
    });

    it('reports a syntax error after filling in', () => {
        expectError(
            codeRecipe(r => void (r.javascript = r.javascript.replace('{{light.SET}},', '{{light.SET}}'))),
            /^javascript: syntax error after filling in \(.*\): ',' expected, in line 4 of the filled-in code: "test\.0\.light_1\.SET"$/,
        );
    });

    it('reports a placeholder in quotes with its line', () => {
        expectError(
            codeRecipe(r => void (r.javascript = r.javascript.replace('log({{text}})', "log('{{text}}')"))),
            /^javascript, line 9: \{\{text\}\} is inside a string: a placeholder becomes a complete value, quotes included\. Write it without quotes, like: const id = \{\{text\}\};$/,
        );
    });

    it('allows any code: the review decides', () => {
        assert.deepEqual(
            errorsOf(codeRecipe(r => void (r.javascript += "exec('ls');\nconst fs = require('node:fs');\n"))),
            [],
        );
    });

    it('checks every device type, with and without optional inputs', () => {
        expectError(
            codeRecipe(r => void (r.javascript = r.javascript.replace('{{light.SET}}', '{{light.ON_SET}}'))),
            /the device type light has no state "ON_SET"/,
        );
    });
});

describe('the code files of the repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recipes-'));
    after(() => rmSync(dir, { recursive: true, force: true }));
    const { javascript, ...json } = codeRecipe();

    const write = (name, content) =>
        writeFileSync(join(dir, name), typeof content === 'string' ? content : `${JSON.stringify(content, null, 4)}\n`);

    it('reads the code from recipes/<id>.js', () => {
        write('code-recipe.json', json);
        write('code-recipe.js', javascript.replace(/\n/g, '\r\n'));
        const [entry] = readRecipes([join(dir, 'code-recipe.json')]);
        assert.equal(entry.recipe.javascript, javascript, 'with \\n only');
        assert.match(entry.codeFile, /code-recipe\.js$/);
        const errors = checkCatalog([entry]);
        assert.deepEqual([...errors.values()][0], []);
    });

    it('wants the code in the file, not in the JSON', () => {
        write('inline.json', { ...json, id: 'inline', javascript });
        const [entry] = readRecipes([join(dir, 'inline.json')]);
        assert.deepEqual(
            entry.fileErrors.map(error => `${error.path}: ${error.message}`),
            ['javascript: the code belongs in the file recipes/inline.js, not into the JSON'],
        );
    });

    it('wants one code file only', () => {
        write('both.json', { ...json, id: 'both' });
        write('both.js', javascript);
        write('both.ts', javascript);
        const [entry] = readRecipes([join(dir, 'both.json')]);
        assert.match(entry.fileErrors[0].message, /^a recipe has one script only: there is .*both\.js and .*both\.ts$/);
    });

    it('finds code without a recipe', () => {
        write('lonely.ts', 'log(1);');
        const orphans = orphanCodeFiles(dir);
        assert.deepEqual(
            [...orphans.values()].flat().map(error => error.message),
            ['there is no recipes/lonely.json: the code of a recipe needs its JSON file'],
        );
    });
});
