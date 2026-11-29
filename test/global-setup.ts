import { buildDist } from "./helpers.js";

/**
 * Builds dist/ once, before any test file runs, for the tests that spawn `node dist/cli.js`. When each of
 * those files built it in its own beforeAll, one file's tsc rewrote dist/ while another's tests ran it, and a
 * spawned CLI now and then read a module mid-write ("does not provide an export named ...").
 */
export default function setup(): void {
  buildDist();
}
