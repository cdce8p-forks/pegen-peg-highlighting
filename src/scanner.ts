import * as vscode from 'vscode';

const IDENTIFIER_RE = /[A-Za-z_]\w*/y;
const RULE_DEFINITION_RE = /[A-Za-z_]\w*(?=[ \t]*[\[(:])/y;
const RULE_FLAG_RE = /(?:(?:[A-Za-z_]\w*)(?:=[A-Za-z_]\w*)?(?:,[ \t]*)?)+(?=\)[ \t]*:)/y;
const NAMED_ITEM_RE = /[A-Za-z_]\w*\s*(?=(?:\[[^\]=]*\])?\s*=)/y;
const TYPE_RE = /[A-Za-z_]\w*\*?/y;
const WHITESPACE_START_LINE_RE = /[ \t]*/y

export interface Name {
    name: string;
    range: vscode.Range;
    isDefinition: boolean;
}

export interface Section {
    text: string;
    kind: SectionKind;
    range: vscode.Range;
}

export enum SectionKind {
    File = 1,
    Definition = 2,
    DefType = 3,
    Flag = 4,
    Assignment = 5,
    AssignType = 6,
    Function = 7,
    String = 8,
    Action = 9,
    Comment = 10,
}

export function isPegenSectionKind(kind: SectionKind): boolean {
    if (
        kind === SectionKind.Definition
        || kind === SectionKind.DefType
        || kind == SectionKind.Flag
        || kind === SectionKind.Assignment
        || kind === SectionKind.AssignType
        || kind === SectionKind.String
        || kind === SectionKind.Action
        || kind === SectionKind.Comment
    ) {
        return false;
    }
    return true;
}

export interface Definition {
    definition: Section;
    defType?: Section;
    flag?: Section;
    rules: Rule[];
    range?: vscode.Range;
}

export interface Rule {
    items: RuleItem[];
    action?: Section;
    range?: vscode.Range;
}

export interface RuleItem {
    assignment?: Section;
    assignType?: Section;
    function?: Section;
}

export function findDefAndRuleFromPosition(definitions_old: Definition[], position: vscode.Position): { def: Definition, rule: Rule | null } | null {
    for (let def of definitions_old) {
        if (def.range!.contains(position)) {
            for (let rule of def.rules) {
                if (rule.range!.contains(position)) {
                    return { def, rule };
                }
            }
            return { def, rule: null };
        }
    }
    return null;
}

// Finds rule definitions and every identifier that could refer to a rule,
// skipping over comments, strings, actions, meta directives, rule return types
// and flags, and the names in named items (`a=expression`).
export function scanText(text: string): { names: Name[], definitions: vscode.DocumentSymbol[], sections: Section[], definitions_old: Definition[] } {
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') {
            lineStarts.push(i + 1);
        }
    }
    // Names are found in order, so the current line only ever moves forward.
    let line = 0;
    const positionAt = (offset: number) => {
        while ((lineStarts[line + 1] ?? Infinity) <= offset) {
            line++;
        }
        return new vscode.Position(line, offset - lineStarts[line]!);
    };

    const names: Name[] = [];
    const definitions: vscode.DocumentSymbol[] = [];
    const push = (start: number, end: number, isDefinition: boolean): Name => {
        const name = { name: text.slice(start, end), range: new vscode.Range(positionAt(start), positionAt(end)), isDefinition };
        names.push(name);
        return name;
    };
    const pushDefinition = (name: Name, end: number) => {
        definitions.push(new vscode.DocumentSymbol(
            name.name, '', vscode.SymbolKind.Class,
            new vscode.Range(name.range.start, positionAt(end)), name.range,
        ));
    }

    const sections: Section[] = [];
    const addSection = (kind: SectionKind, start: number, end: number) => {
        const section = {
            text: text.slice(start, end), kind: kind, range: new vscode.Range(positionAt(start), positionAt(end))
        };
        sections.push(section);
        return section;
    }

    const definitions_old: Definition[] = [];
    const assignDefRanges = (definitions_old: Definition[]) => {
        for (let def of definitions_old) {
            const defStart = def.definition.range.start;
            let ruleEnd: vscode.Position | undefined = undefined;
            for (let rule of def.rules) {
                const ruleStart = rule.items[0]?.assignment?.range.start ?? rule.items[0]?.function?.range.start;
                ruleEnd = rule.action?.range.end ?? rule.items[rule.items.length - 1]?.function?.range.end;
                rule.range = new vscode.Range(ruleStart!, ruleEnd!);
            }
            def.range = new vscode.Range(defStart, ruleEnd!);
        }
    }

    let inMeta = false;
    let inRuleHeader = false;
    let inAssignment = false;
    let i = 0;
    let end = 0;
    let delimiter = "";
    let def_old: Definition | null = null;
    let rule: Rule | null = null;
    let ruleItem: RuleItem | null = null;
    let defName: Name | null = null;
    let defEnd = 0;
    while (i < text.length) {
        const ch = text[i];
        const atLineStart = i === 0 || text[i - 1] === '\n';
        if (ch === '\n') {
            inMeta = false;
            i++;
        } else if (ch === ' ' || ch === '\t') {
            const endWhitespace = matchEnd(WHITESPACE_START_LINE_RE, text, i);
            i = endWhitespace ?? i + 1;
        } else if (ch === '#') {
            end = skipLine(text, i);
            addSection(SectionKind.Comment, i, end);
            i = end;
        } else if (ch === "'" || ch === '"') {
            ({ idx: end, delimiter } = skipString(text, i));
            const section = addSection(SectionKind.String, i + delimiter.length, end - delimiter.length);
            if (def_old !== null) {
                if (ruleItem === null) {
                    ruleItem = { function: section };
                } else {
                    ruleItem.function = section;
                }
                if (rule === null) {
                    rule = { items: [ruleItem] };
                    def_old!.rules.push(rule)
                } else {
                    rule.items.push(ruleItem);
                }
            }
            defEnd = i;
            i = end;
        } else if (ch === '{') {
            end = skipAction(text, i);
            const section = addSection(SectionKind.Action, i + 1, end - 1);
            rule!.action = section;
            rule = null;
            ruleItem = null;
            i = end;
            defEnd = i;
        } else if (ch === ')' || ch === ']' || ch === '?' || ch === '+' || ch === '*') {
            i++;
            defEnd = i;
        } else if (ch === '@' && atLineStart) {
            inMeta = true;
            i++;
        } else if (ch === '|') {
            rule = { items: [] };
            ruleItem = null;
            def_old!.rules.push(rule);
            i++;
        } else if (ch === '[' && (inRuleHeader || inAssignment)) {
            i++;
            const typeEnd = matchEnd(TYPE_RE, text, i);
            if (typeEnd !== undefined) {
                const section = addSection(inRuleHeader ? SectionKind.DefType : SectionKind.AssignType, i, typeEnd);
                if (inRuleHeader) {
                    def_old!.defType = section;
                } else {
                    ruleItem!.assignType = section;
                }
                i = typeEnd;
            }
        } else if (ch === '(' && inRuleHeader) {
            i++;
            const flagsEnd = matchEnd(RULE_FLAG_RE, text, i);
            if (flagsEnd !== undefined) {
                const section = addSection(SectionKind.Flag, i, flagsEnd);
                def_old!.flag = section;
                i = flagsEnd;
            }
        } else if (ch === ':' && inRuleHeader) {
            inRuleHeader = false;
            i++;
        } else if (inMeta || inRuleHeader) {
            i = matchEnd(IDENTIFIER_RE, text, i) ?? i + 1;
        } else if (ch === '=' && inAssignment) {
            inAssignment = false;
            i++;
        } else {
            const definitionEnd = atLineStart ? matchEnd(RULE_DEFINITION_RE, text, i) : undefined;
            const namedItemEnd = matchEnd(NAMED_ITEM_RE, text, i);
            const identifierEnd = matchEnd(IDENTIFIER_RE, text, i);
            if (definitionEnd !== undefined) {
                if (defName !== null) {
                    pushDefinition(defName, defEnd);
                }
                defName = push(i, definitionEnd, true);
                defEnd = definitionEnd;
                inRuleHeader = true;
                const section = addSection(SectionKind.Definition, i, definitionEnd);
                def_old = { definition: section, rules: [] };
                definitions_old.push(def_old);
                rule = null;
                ruleItem = null;
                i = definitionEnd;
            } else if (namedItemEnd !== undefined) {
                const section = addSection(SectionKind.Assignment, i, namedItemEnd);
                inAssignment = true;
                ruleItem = { assignment: section };
                if (rule === null) {
                    rule = { items: [ruleItem] };
                    def_old?.rules.push(rule);
                } else {
                    rule.items.push(ruleItem);
                }
                i = namedItemEnd;
            } else if (identifierEnd !== undefined) {
                push(i, identifierEnd, false);
                const section = addSection(SectionKind.Function, i, identifierEnd);
                if (ruleItem === null) {
                    ruleItem = { function: section };
                    if (rule === null) {
                        rule = { items: [ruleItem] };
                        def_old?.rules.push(rule);
                    } else {
                        rule.items.push(ruleItem);
                    }
                } else {
                    ruleItem.function = section;
                }
                ruleItem = null;
                i = identifierEnd;
                defEnd = i;
            } else {
                i++;
            }
        }
    }
    if (defName !== null) {
        pushDefinition(defName, defEnd);
    }
    assignDefRanges(definitions_old);
    return { names, definitions, sections, definitions_old };
}

function matchEnd(re: RegExp, text: string, start: number): number | undefined {
    re.lastIndex = start;
    const match = re.exec(text);
    return match ? start + match[0].length : undefined;
}

function skipLine(text: string, start: number): number {
    const end = text.indexOf('\n', start);
    return end < 0 ? text.length : end;
}

function skipString(text: string, start: number): {idx: number, delimiter: string } {
    const quote = text[start]!;
    const delimiter = text.startsWith(quote.repeat(3), start) ? quote.repeat(3) : quote;
    let i = start + delimiter.length;
    while (i < text.length) {
        if (text[i] === '\\') {
            i += 2;
        } else if (text.startsWith(delimiter, i)) {
            return {idx: i + delimiter.length, delimiter};
        } else if (delimiter.length === 1 && text[i] === '\n') {
            return {idx: i, delimiter};
        } else {
            i++;
        }
    }
    return {idx: i, delimiter};
}

function skipAction(text: string, start: number): number {
    let depth = 0;
    let i = start;
    while (i < text.length) {
        const ch = text[i];
        if (ch === "'" || ch === '"') {
            i = skipString(text, i).idx;
        } else if (text.startsWith('//', i)) {
            i = skipLine(text, i);
        } else if (text.startsWith('/*', i)) {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 2;
        } else {
            if (ch === '{') {
                depth++;
            } else if (ch === '}' && --depth === 0) {
                return i + 1;
            }
            i++;
        }
    }
    return i;
}
