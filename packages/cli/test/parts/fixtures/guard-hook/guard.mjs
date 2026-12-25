// Φύλακας δοκιμής: αρνείται κάθε αλλαγή αρχείου με όνομα γ.txt (test guard: refuses each change of a file called γ.txt).
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (piece) => {
  input += piece;
});
process.stdin.on("end", () => {
  const isGamma = input.includes("γ.txt");
  process.stdout.write(
    JSON.stringify(
      isGamma ? { action: "deny", reason: "όχι το γ" } : { action: "allow", reason: "εντάξει" },
    ),
  );
});
