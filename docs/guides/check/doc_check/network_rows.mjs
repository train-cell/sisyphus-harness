// Prints the rows of the table of the network as JSON. Read by docs/guides/check/doc_check/network.py.
const here = new URL(".", import.meta.url);
const table = await import(new URL("../../../../packages/cli/src/work/network.ts", here));
process.stdout.write(JSON.stringify(table.NETWORK_ROWS));
