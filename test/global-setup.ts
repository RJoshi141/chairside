import { execFileSync } from "node:child_process";

// Fresh test database per run: drop, create, migrate, seed. Never touches the dev DB.
export default function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set");
  const dbmate = ["--url", url, "--migrations-dir", "db/migrations", "--no-dump-schema"];
  execFileSync("dbmate", [...dbmate, "drop"], { stdio: "ignore" });
  execFileSync("dbmate", [...dbmate, "up"], { stdio: "inherit" });
  execFileSync("psql", [url, "-q", "-v", "ON_ERROR_STOP=1", "-f", "db/seed.sql"], { stdio: "inherit" });
}
