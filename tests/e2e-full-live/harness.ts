export function assertFixtureGate(input: {
  files: Array<{ filename: string }>;
  expected_path: string;
  expected_content: string;
  actual_content: string;
}): void {
  if (!input.files.some((file) => file.filename === input.expected_path)) {
    throw new Error(`missing expected fixture path ${input.expected_path}`);
  }
  if (input.actual_content !== input.expected_content) {
    throw new Error(`fixture content mismatch for ${input.expected_path}`);
  }
}
