/** What an external worker is told beside its part. Our own agents have this from their prompt, and it has a prompt of its own. */
export const orderFor = (goal: string): string =>
  `${goal}

You work alone: nobody reads along and nobody can answer a question. Decide by yourself, and say at the end what you have assumed and what is not done.
You have no network here, and you can write only in this folder.
Do not commit and do not change branches. Leave your changes as they are in the files.
Tests that are there already, and files that say how the project is tested, are not yours to change unless your places name them. Work that changes them is not taken.`;
