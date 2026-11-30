/**
 * Terminal UI for the workspace commands: colour (off when piped or NO_COLOR is set), a spinner for slow steps, and
 * prompts that degrade to their default when there is no terminal (CI, pipes) instead of hanging.
 */
import { createInterface } from 'node:readline/promises'

export const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CI
const color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR
const paint = (open: number, close: number) => (s: string) => (color ? `\u001b[${open}m${s}\u001b[${close}m` : s)
export const bold = paint(1, 22)
export const dim = paint(2, 22)
export const red = paint(31, 39)
export const green = paint(32, 39)
export const yellow = paint(33, 39)
export const cyan = paint(36, 39)

export const sym = {
    ok: green('✔'),
    warn: yellow('!'),
    fail: red('✘'),
    arrow: cyan('→'),
    dot: dim('·'),
}

export function title(text: string, subtitle?: string): void {
    console.log(`\n${bold(text)}${subtitle ? `  ${dim(subtitle)}` : ''}`)
}

/** A numbered phase header: `[2/4] GitHub`. */
export function step(index: number, total: number, text: string): void {
    console.log(`\n${cyan(`[${index}/${total}]`)} ${bold(text)}`)
}

export const line = {
    ok: (msg: string) => console.log(`  ${sym.ok} ${msg}`),
    warn: (msg: string, hint?: string) => console.log(`  ${sym.warn} ${msg}${hint ? `\n      ${dim(hint)}` : ''}`),
    fail: (msg: string, hint?: string) => console.log(`  ${sym.fail} ${msg}${hint ? `\n      ${dim(hint)}` : ''}`),
    info: (msg: string) => console.log(`  ${sym.dot} ${dim(msg)}`),
}

/** Show a spinner while an async task runs; resolves to the task's result and prints one outcome line. */
export async function spin<T>(label: string, task: () => Promise<T> | T, done?: (r: T) => string): Promise<T> {
    if (!interactive) {
        const r = await task()
        line.ok(done ? done(r) : label)
        return r
    }
    const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
    let i = 0
    const timer = setInterval(() => process.stdout.write(`\r  ${cyan(frames[i++ % frames.length] as string)} ${label}`), 80)
    try {
        // Let the spinner paint at least once: the task may be synchronous and block the event loop.
        await new Promise((r) => setTimeout(r, 0))
        const r = await task()
        clearInterval(timer)
        process.stdout.write(`\r\u001b[2K  ${sym.ok} ${done ? done(r) : label}\n`)
        return r
    } catch (err) {
        clearInterval(timer)
        process.stdout.write(`\r\u001b[2K  ${sym.fail} ${label}\n`)
        throw err
    }
}

async function ask(question: string): Promise<string> {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
        return (await rl.question(question)).trim()
    } finally {
        rl.close()
    }
}

/** Yes/no. Without a terminal it answers `fallback`, so scripted runs never block. */
export async function confirm(question: string, fallback = true): Promise<boolean> {
    if (!interactive) return fallback
    const answer = (await ask(`  ${cyan('?')} ${question} ${dim(fallback ? '[Y/n]' : '[y/N]')} `)).toLowerCase()
    if (answer === '') return fallback
    return answer === 'y' || answer === 'yes'
}

export type Choice<T> = { value: T; label: string; hint?: string; selected?: boolean }

/**
 * Multi-select by number: `1,3`, `2-4`, `all`, `none`; Enter keeps the pre-selected items. Without a terminal it
 * returns the pre-selected items.
 */
export async function multiSelect<T>(question: string, choices: Choice<T>[]): Promise<T[]> {
    const preset = choices.filter((c) => c.selected).map((c) => c.value)
    if (!interactive || choices.length === 0) return preset
    console.log(`  ${cyan('?')} ${question}`)
    choices.forEach((c, i) => {
        const mark = c.selected ? green('◉') : dim('○')
        console.log(`    ${mark} ${bold(String(i + 1))}. ${c.label}${c.hint ? `  ${dim(c.hint)}` : ''}`)
    })
    for (;;) {
        const answer = (await ask(`    ${dim('numbers (1,3 · 2-4 · all · none), Enter = keep ◉:')} `)).toLowerCase()
        if (answer === '') return preset
        if (answer === 'all') return choices.map((c) => c.value)
        if (answer === 'none') return []
        const picked = new Set<number>()
        let valid = true
        for (const part of answer.split(/[\s,]+/).filter(Boolean)) {
            const range = part.match(/^(\d+)-(\d+)$/)
            const from = range ? Number(range[1]) : Number(part)
            const to = range ? Number(range[2]) : from
            if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > choices.length || from > to) valid = false
            else for (let n = from; n <= to; n += 1) picked.add(n - 1)
        }
        if (valid && picked.size > 0) return [...picked].sort((a, b) => a - b).map((n) => choices[n]!.value)
        console.log(`    ${sym.fail} ${dim(`pick between 1 and ${choices.length}`)}`)
    }
}

/** A boxed list of next steps, the last thing a command prints. */
export function nextSteps(items: [command: string, why: string][]): void {
    const width = Math.max(...items.map(([c]) => c.length))
    console.log(`\n${bold('Next')}`)
    for (const [command, why] of items) console.log(`  ${sym.arrow} ${cyan(command.padEnd(width))}  ${dim(why)}`)
    console.log()
}
