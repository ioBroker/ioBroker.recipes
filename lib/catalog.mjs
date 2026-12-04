/**
 * Reading the recipe files and building the catalog that ioBroker.javascript loads.
 *
 * A recipe is `recipes/<id>.json`. The code of a JavaScript or TypeScript recipe is next to it in
 * `recipes/<id>.js` or `recipes/<id>.ts`, so that it can be read in a pull request like any code; it
 * goes into the property "javascript" or "typescript" when the file is read.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODE_KINDS } from './code.mjs';
import { checkCatalog } from './check.mjs';
import { locate } from './template.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const RECIPES_DIR = join(ROOT, 'recipes');

/** Version of the format of recipes.json, raised when ioBroker.javascript has to read it differently */
export const CATALOG_FORMAT = 1;

/** The recipe files, sorted */
export function recipeFiles(dir = RECIPES_DIR) {
    return readdirSync(dir)
        .filter(name => name.endsWith('.json'))
        .sort()
        .map(name => join(dir, name));
}

/** A path as it is shown: relative to the current directory, with "/" */
function shownPath(path) {
    return relative(process.cwd(), path).replace(/\\/g, '/') || path;
}

/** Code files without a recipe of the same name, as an error per file */
export function orphanCodeFiles(dir = RECIPES_DIR) {
    const errors = new Map();
    const extensions = Object.values(CODE_KINDS).map(kind => kind.extension);
    for (const name of readdirSync(dir).sort()) {
        const extension = extensions.find(ext => name.endsWith(ext));
        if (extension && !existsSync(join(dir, `${name.slice(0, -extension.length)}.json`))) {
            const id = name.slice(0, -extension.length);
            errors.set(shownPath(join(dir, name)), [
                { path: 'file', message: `there is no recipes/${id}.json: the code of a recipe needs its JSON file` },
            ]);
        }
    }
    return errors;
}

/**
 * Puts the code of a JavaScript or TypeScript recipe from its file into the recipe.
 *
 * @returns {{ codeFile?: string, fileErrors: object[] }}
 */
function readCode(path, fileId, recipe) {
    const fileErrors = [];
    const found = Object.entries(CODE_KINDS)
        .map(([kind, { extension }]) => ({ kind, path: join(dirname(path), `${fileId}${extension}`) }))
        .filter(item => existsSync(item.path));
    const isObject = recipe && typeof recipe === 'object' && !Array.isArray(recipe);
    for (const kind of Object.keys(CODE_KINDS)) {
        if (isObject && recipe[kind] !== undefined) {
            fileErrors.push({
                path: kind,
                message: `the code belongs in the file recipes/${fileId}${CODE_KINDS[kind].extension}, not into the JSON`,
            });
        }
    }
    if (found.length > 1) {
        fileErrors.push({
            path: 'file',
            message: `a recipe has one script only: there is ${found.map(item => shownPath(item.path)).join(' and ')}`,
        });
        return { fileErrors };
    }
    if (!found.length || !isObject || fileErrors.length) {
        return { fileErrors };
    }
    const [{ kind, path: codePath }] = found;
    const codeFile = shownPath(codePath);
    try {
        recipe[kind] = readFileSync(codePath, 'utf8').replace(/\r\n/g, '\n');
    } catch (error) {
        fileErrors.push({ path: codeFile, message: `cannot read the file: ${error.message}` });
    }
    return { codeFile, fileErrors };
}

/**
 * Reads recipe files, with the code of JavaScript and TypeScript recipes.
 *
 * @param {string[]} files paths
 * @returns {{ file: string, fileId: string, recipe?: object, parseError?: string, codeFile?: string, fileErrors?: object[] }[]}
 */
export function readRecipes(files) {
    return files.map(path => {
        const file = shownPath(path);
        const fileId = basename(path).replace(/\.json$/, '');
        let text;
        try {
            text = readFileSync(path, 'utf8');
        } catch (error) {
            return { file, fileId, parseError: `cannot read the file: ${error.message}` };
        }
        let recipe;
        try {
            recipe = JSON.parse(text);
        } catch (error) {
            const position = Number(error.message.match(/position (\d+)/)?.[1]);
            const where = Number.isFinite(position) ? ` (line ${locate(text, position).line})` : '';
            return { file, fileId, parseError: `the file is no valid JSON${where}: ${error.message}` };
        }
        return { file, fileId, recipe, ...readCode(path, fileId, recipe) };
    });
}

/**
 * Checks recipe files.
 *
 * @param {string[]} files paths
 * @param {{ orphans?: boolean }} options `orphans`: also report code files in recipes/ without a recipe
 * @returns {{ entries: object[], errors: Map<string, object[]> }}
 */
export function validateFiles(files, { orphans = false } = {}) {
    const entries = readRecipes(files);
    const errors = checkCatalog(entries);
    if (orphans) {
        for (const [file, list] of orphanCodeFiles()) {
            errors.set(file, list);
        }
    }
    return { entries, errors };
}

/**
 * The catalog: all recipes, sorted by ID, and when it was built.
 *
 * @param {object[]} recipes
 */
export function buildCatalog(recipes, buildTime = new Date()) {
    return {
        format: CATALOG_FORMAT,
        buildTime: buildTime.toISOString(),
        recipes: recipes
            .map(recipe => {
                // only for editors, the catalog does not need it
                const { $schema, ...rest } = recipe;
                return rest;
            })
            .sort((a, b) => a.id.localeCompare(b.id)),
    };
}

/** Prints the result of a check, returns the number of files with errors */
export function report(errors, { quiet = false } = {}) {
    let failed = 0;
    for (const [file, list] of errors) {
        if (list.length) {
            failed++;
            console.error(`\nx ${file}`);
            for (const error of list) {
                console.error(`    ${error.path}: ${error.message}`);
            }
        } else if (!quiet) {
            console.log(`ok ${file}`);
        }
    }
    const total = errors.size;
    if (failed) {
        console.error(`\n${failed} of ${total} recipe(s) have errors`);
    } else {
        console.log(`\n${total} recipe(s) are valid`);
    }
    return failed;
}
