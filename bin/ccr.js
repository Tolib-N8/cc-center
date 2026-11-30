#!/usr/bin/env node
import { runWrapper } from '../src/wrapper.js';

runWrapper(process.argv.slice(2)).catch((e) => {
  console.error(`ccr: ${e.message}`);
  process.exit(1);
});
