export default {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  mutate: ["src/**/*.ts"],
  incremental: !process.env.CI,
  concurrency: 2,
  reporters: ["clear-text", "html"],
};
