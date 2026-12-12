// Usage: node merge-settings.mjs <repository settings.json> <installed settings.json>
// Prints the installed Herdr Desktop settings with the repository's keys applied, or nothing
// when the installed file already holds them, so the person's own settings survive an install.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function readObject(path, { optional = false } = {}) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (optional && error.code === "ENOENT") return null;
    throw error;
  }
  const document = JSON.parse(text.replace(/^﻿/, ""));
  if (!isObject(document)) throw new Error(`${path} is not a JSON object.`);
  return document;
}

function merge(installed, repository) {
  const merged = { ...installed };
  for (const [key, value] of Object.entries(repository)) {
    merged[key] = isObject(value) && isObject(installed[key]) ? merge(installed[key], value) : value;
  }
  return merged;
}

const [repositoryPath, installedPath] = process.argv.slice(2);
const repository = readObject(repositoryPath);
const installed = readObject(installedPath, { optional: true });
const merged = merge(installed ?? {}, repository);
if (!isDeepStrictEqual(merged, installed)) process.stdout.write(`${JSON.stringify(merged, null, 2)}\n`);
