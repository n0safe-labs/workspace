import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageError, locateComposeFile, parseArgs, takeProfiles } from './compose-run'

describe('parseArgs', () => {
    it('splits its own options from profiles and compose arguments', () => {
        const parsed = parseArgs(['--file', 'a.yml', '--require-profile', 'api', 'up', '--build'])
        expect(parsed).toMatchObject({ file: 'a.yml', requireProfile: true, rest: ['api', 'up', '--build'], defaultCommand: ['up', '--watch'] })
    })
    it('accepts the --file= and --dir= spellings and a custom default command', () => {
        const parsed = parseArgs(['--file=a.yml', '--dir=docker', '--default', 'up --build'])
        expect(parsed).toMatchObject({ file: 'a.yml', dir: 'docker', defaultCommand: ['up', '--build'] })
    })
    it('requires --file', () => {
        expect(() => parseArgs(['up'])).toThrow(UsageError)
    })
    it('rejects an option with no value', () => {
        expect(() => parseArgs(['--file'])).toThrow(UsageError)
    })
})

describe('takeProfiles', () => {
    const known = ['all', 'api', 'web']
    it('consumes leading names only while each is a declared profile', () => {
        expect(takeProfiles(['api', 'web', 'up', '--build'], known)).toEqual({ profiles: ['api', 'web'], rest: ['up', '--build'] })
    })
    it('treats comma and whitespace as separators and drops duplicates', () => {
        expect(takeProfiles(['api,web api'], known)).toEqual({ profiles: ['api', 'web'], rest: [] })
    })
    it('stops at a compose command, so `down` is never taken for a profile', () => {
        expect(takeProfiles(['down'], known)).toEqual({ profiles: [], rest: ['down'] })
    })
    it('consumes nothing when the file declares no profiles', () => {
        expect(takeProfiles(['up', '--build'], [])).toEqual({ profiles: [], rest: ['up', '--build'] })
    })
})

describe('locateComposeFile', () => {
    const dirs: string[] = []
    afterEach(() => {
        for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
    })
    const project = () => {
        const d = mkdtempSync(join(tmpdir(), 'compose-run-'))
        dirs.push(d)
        return d
    }
    it('finds a file in infra/docker/compose before the project root', () => {
        const root = project()
        mkdirSync(join(root, 'infra/docker/compose'), { recursive: true })
        writeFileSync(join(root, 'infra/docker/compose/x.yml'), '')
        writeFileSync(join(root, 'x.yml'), '')
        expect(locateComposeFile(root, 'x.yml', undefined).path).toBe(join(root, 'infra/docker/compose/x.yml'))
    })
    it('falls back to the project root', () => {
        const root = project()
        writeFileSync(join(root, 'docker-compose.yml'), '')
        expect(locateComposeFile(root, 'docker-compose.yml', undefined).path).toBe(join(root, 'docker-compose.yml'))
    })
    it('looks only in --dir when it is given', () => {
        const root = project()
        writeFileSync(join(root, 'x.yml'), '')
        expect(locateComposeFile(root, 'x.yml', 'elsewhere').path).toBeUndefined()
    })
})
