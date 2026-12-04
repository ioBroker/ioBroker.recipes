/**
 * Checks of the code of a JavaScript or TypeScript recipe after it was filled in: the syntax, and that
 * every placeholder became a value of its own. A placeholder in quotes (`'{{light.SET}}'`) would give a
 * text with quotes in it, `"\"hm.0.lamp.SET\""`, which no check of the syntax finds.
 */
import ts from 'typescript';

/** JavaScript runs inside an async function, so `await` and `return` work at the top, as in the adapter */
const JS_PREFIX = '(async () => {\n';
const JS_SUFFIX = '\n})();\n';

/** The kinds of code a recipe can have, by the name of its property */
export const CODE_KINDS = {
    javascript: { extension: '.js', scriptKind: ts.ScriptKind.JS, fileName: 'script.js' },
    typescript: { extension: '.ts', scriptKind: ts.ScriptKind.TS, fileName: 'script.ts' },
};

/** The line of an offset, counted from 1, and its text */
function lineAt(text, offset) {
    const start = text.lastIndexOf('\n', offset - 1) + 1;
    const end = text.indexOf('\n', offset);
    return {
        line: text.slice(0, offset).split('\n').length,
        text: text.slice(start, end < 0 ? undefined : end).trim(),
    };
}

function isJsDoc(node) {
    return node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode;
}

/**
 * The token (a node without children) that contains the offset; null if the offset is in white space
 * or a comment
 */
function tokenAt(sourceFile, offset) {
    let node = sourceFile;
    for (;;) {
        const children = node.getChildren(sourceFile);
        if (!children.length) {
            return node === sourceFile ? null : node;
        }
        const child = children.find(item => item.getStart(sourceFile) <= offset && offset < item.getEnd());
        if (!child || isJsDoc(child)) {
            return null;
        }
        node = child;
    }
}

/** The smallest node that starts and ends exactly there */
function nodeExactly(sourceFile, start, end) {
    let found = null;
    const visit = node => {
        if (node.getStart(sourceFile) <= start && end <= node.getEnd()) {
            if (node.getStart(sourceFile) === start && node.getEnd() === end) {
                found = node;
            }
            node.getChildren(sourceFile).forEach(visit);
        }
    };
    visit(sourceFile);
    return found;
}

const STRING_TOKENS = new Set([
    ts.SyntaxKind.StringLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral,
    ts.SyntaxKind.TemplateHead,
    ts.SyntaxKind.TemplateMiddle,
    ts.SyntaxKind.TemplateTail,
    ts.SyntaxKind.RegularExpressionLiteral,
    ts.SyntaxKind.JsxText,
]);

/** The node a value of this kind must be */
function isValueNode(node, kind) {
    if (!node) {
        return false;
    }
    if (kind === 'string') {
        return node.kind === ts.SyntaxKind.StringLiteral;
    }
    if (kind === 'boolean') {
        return node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword;
    }
    // a negative number is put in parentheses
    return node.kind === ts.SyntaxKind.NumericLiteral || node.kind === ts.SyntaxKind.ParenthesizedExpression;
}

/**
 * Checks filled-in code.
 *
 * @param {string} code the code, filled in
 * @param {'javascript' | 'typescript'} kind
 * @param {{ start: number, end: number, kind: string, node: object }[]} places where the values went, from renderPlaced()
 * @returns {{ syntax: { line: number, text: string, message: string }[], misplaced: { node: object, where: string }[] }}
 *   `line` is the line of the filled-in code, `misplaced` the placeholders that are no value of their own
 */
export function checkCode(code, kind, places = []) {
    const { scriptKind, fileName } = CODE_KINDS[kind];
    const prefix = kind === 'javascript' ? JS_PREFIX : '';
    const text = kind === 'javascript' ? `${JS_PREFIX}${code}${JS_SUFFIX}` : code;

    const { diagnostics = [] } = ts.transpileModule(text, {
        fileName,
        reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, allowJs: true },
    });
    const syntax = [];
    for (const diagnostic of diagnostics) {
        if (diagnostic.start === undefined) {
            continue;
        }
        const offset = Math.min(Math.max(diagnostic.start - prefix.length, 0), code.length);
        const { line, text: lineText } = lineAt(code, offset);
        const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ').replace(/\.$/, '');
        syntax.push({ line, text: lineText, message });
    }

    const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind);
    const misplaced = [];
    for (const place of places) {
        const start = place.start + prefix.length;
        const end = place.end + prefix.length;
        const token = tokenAt(sourceFile, start);
        if (!token) {
            // in a comment
            continue;
        }
        if (STRING_TOKENS.has(token.kind) && (token.getStart(sourceFile) < start || token.getEnd() > end)) {
            // also with syntax errors: a placeholder in "..." breaks the string, and this says why
            misplaced.push({ node: place.node, where: 'string' });
        } else if (!syntax.length && !isValueNode(nodeExactly(sourceFile, start, end), place.kind)) {
            misplaced.push({ node: place.node, where: 'code' });
        }
    }
    return { syntax, misplaced };
}
