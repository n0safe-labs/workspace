#!/usr/bin/env bun
import { run } from './compose-run'

process.exit(run(process.argv.slice(2)))
