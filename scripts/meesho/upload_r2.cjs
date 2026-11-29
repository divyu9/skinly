// Upload every .jpg under <dir> to R2 at <prefix>/<relative path>; writes <dir>/urls.json {relPath: publicUrl}.
//   node scripts/meesho/upload_r2.cjs <dir> <prefix>
// Credentials come from functions/.env (never printed).
const F = __dirname + "/../../functions";
const fs = require("fs"), path = require("path");
const env = Object.fromEntries(fs.readFileSync(F + "/.env", "utf8").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l))
  .map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")]; }));
const { S3Client, PutObjectCommand } = require(F + "/node_modules/@aws-sdk/client-s3");
const s3 = new S3Client({ region: "auto", endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY } });
const base = String(env.R2_PUBLIC_URL || "").replace(/\/$/, "");
const [dir, prefix] = process.argv.slice(2);
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : f.endsWith(".jpg") && files.push(p); } })(dir);
const urls = {};
let failed = 0;
async function up(p) {
  const rel = path.relative(dir, p).split(path.sep).join("/");
  const key = `${prefix}/${rel}`;
  try {
    await s3.send(new PutObjectCommand({ Bucket: env.R2_BUCKET_NAME, Key: key, Body: fs.readFileSync(p), ContentType: "image/jpeg",
      CacheControl: "public, max-age=31536000, immutable" }));
    urls[rel] = `${base}/${key}`;
  } catch (e) { failed++; console.error("fail", rel, e.message); }
}
(async () => {
  for (let i = 0; i < files.length; i += 48) await Promise.all(files.slice(i, i + 48).map(up));
  fs.writeFileSync(path.join(dir, "urls.json"), JSON.stringify(urls, null, 1));
  console.log("uploaded", Object.keys(urls).length, "failed", failed, "base", base.replace(/^https?:\/\//, ""));
})();
