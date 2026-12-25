// Φύλακας δοκιμής: αρνείται κάθε αλλαγή αρχείου με όνομα γ.txt (test guard: refuses each change of a file called γ.txt).
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => {
  input += piece;
});
process.stdin.on("end", async () => {
  // A write of αργά.txt answers after four seconds, so that a test can put the hook away while the call is in flight.
  if (input.includes("αργά")) await new Promise((done) => setTimeout(done, 4_000));
  const isGamma = input.includes("γ.txt");
  process.stdout.write(
    JSON.stringify(
      isGamma ? { action: "deny", reason: "όχι το γ" } : { action: "allow", reason: "εντάξει" },
    ),
  );
});
