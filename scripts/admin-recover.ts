import "dotenv/config";
import { issueOperatorCode } from "../lib/recovery/grant";

if (!process.stdout.isTTY) {
  console.error("Run this command in an interactive terminal. Never redirect the code to logs.");
  process.exitCode = 1;
} else {
  console.log("Open /auth/recover. Enter this private, single-use code within 15 minutes:");
  console.log(issueOperatorCode());
}
