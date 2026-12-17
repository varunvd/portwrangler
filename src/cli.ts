import { ToolMissingError } from './exec.js';
import { createProgram } from './program.js';

createProgram()
  .parseAsync(process.argv)
  .catch((err: unknown) => {
    if (err instanceof ToolMissingError) {
      console.error(`portwrangler: ${err.message}`);
    } else {
      console.error(`portwrangler: ${err instanceof Error ? err.message : String(err)}`);
    }
    process.exitCode = 1;
  });
