/**
 * Import the FITXNET branded exercise videos as SYSTEM exercises.
 *
 * Source: the local folder "تمارين fitxnet - علامة Fitxnet/<muscle>/<name>.mp4"
 * (121 short demo clips, grouped by muscle). Each video is uploaded to the
 * system Cloudinary folder (trainygo/system/exercises) via a signed REST
 * upload — no SDK needed, same signing approach as cloudinary-destroy.ts —
 * and an Exercise document is upserted with isSystemExercise=true.
 *
 * Idempotent on BOTH sides:
 *   - Cloudinary: fixed ascii public_id per clip (overwrite=true), so a re-run
 *     replaces the asset instead of creating a duplicate.
 *   - MongoDB: upsert keyed by (importSource="fitxnet", externalId).
 *
 * Run:
 *   npx tsx scripts/import-fitxnet-videos.mts --dry-run      # validate, no I/O
 *   npx tsx scripts/import-fitxnet-videos.mts --limit 3      # first 3 only
 *   npx tsx scripts/import-fitxnet-videos.mts                # full live import
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { ExerciseCategory } from "@/lib/constants";

// ─── env loading (same pattern as import-free-exercise-db.mts) ───────────────
function loadEnv() {
  if (process.env.MONGODB_URI && process.env.CLOUDINARY_CLOUD_NAME) return;
  try {
    const file = readFileSync(resolve(process.cwd(), ".env.local"), "utf-8");
    for (const line of file.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (!m) continue;
      const key = m[1];
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch { /* rely on real env */ }
}
loadEnv();

// ─── mongodb+srv → direct fallback (DNS SRV may be blocked) ──────────────────
function resolveDirectUriFallback(srvUri: string): string | null {
  const m = srvUri.match(/^mongodb\+srv:\/\/([^@]+)@([^/]+)\/([^?]*)(\?.*)?$/);
  if (!m) return null;
  const [, userinfo, host, db, query] = m;
  try {
    const srvOut = execFileSync("nslookup", ["-type=SRV", `_mongodb._tcp.${host}`], { encoding: "utf-8" });
    const hosts = [...srvOut.matchAll(/svr hostname\s*=\s*(\S+)/g)].map((x) => `${x[1]}:27017`);
    if (hosts.length === 0) return null;
    const txtOut = execFileSync("nslookup", ["-type=TXT", host], { encoding: "utf-8" });
    const txtMatch = txtOut.match(/"([^"]+)"/);
    const txtOptions = txtMatch ? txtMatch[1] : "";
    const params = new URLSearchParams((query ?? "?").replace(/^\?/, ""));
    params.set("ssl", "true");
    if (!params.has("retryWrites")) params.set("retryWrites", "true");
    if (!params.has("w")) params.set("w", "majority");
    const merged = `${txtOptions}${txtOptions ? "&" : ""}${params.toString()}`;
    return `mongodb://${userinfo}@${hosts.join(",")}/${db}?${merged}`;
  } catch {
    return null;
  }
}
async function ensureMongoUriResolvable() {
  const uri = process.env.MONGODB_URI;
  if (!uri?.startsWith("mongodb+srv://")) return;
  const mongoose = (await import("mongoose")).default;
  try {
    const probe = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 5000 }).asPromise();
    await probe.close();
    return;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("querySrv")) throw err;
    console.log("mongodb+srv:// DNS lookup blocked — resolving a direct URI via nslookup...");
    const direct = resolveDirectUriFallback(uri);
    if (!direct) throw err;
    process.env.MONGODB_URI = direct;
    console.log("Resolved a direct (non-SRV) connection URI.");
  }
}

// ─── Cloudinary signed video upload (no SDK) ─────────────────────────────────
const SYSTEM_FOLDER = "trainygo/system/exercises";

async function uploadVideo(filePath: string, publicId: string): Promise<{ url: string; publicId: string }> {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) throw new Error("Cloudinary credentials not configured");

  const timestamp = Math.floor(Date.now() / 1000);
  // Params to sign, alphabetical, excluding file/api_key/resource_type.
  const signParams: Record<string, string> = {
    folder: SYSTEM_FOLDER,
    overwrite: "true",
    public_id: publicId,
    timestamp: String(timestamp),
  };
  const toSign = Object.keys(signParams)
    .sort()
    .map((k) => `${k}=${signParams[k]}`)
    .join("&");
  const signature = createHash("sha1").update(toSign + apiSecret).digest("hex");

  const bytes = readFileSync(filePath);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "video/mp4" }), `${publicId}.mp4`);
  form.append("api_key", apiKey);
  form.append("timestamp", String(timestamp));
  form.append("folder", SYSTEM_FOLDER);
  form.append("overwrite", "true");
  form.append("public_id", publicId);
  form.append("signature", signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/video/upload`, {
    method: "POST",
    body: form,
  });
  const json = (await res.json()) as { secure_url?: string; public_id?: string; error?: { message: string } };
  if (!res.ok || !json.secure_url || !json.public_id) {
    throw new Error(`Cloudinary upload failed: ${json.error?.message ?? res.status}`);
  }
  return { url: json.secure_url, publicId: json.public_id };
}

// ─── exercise data (121 clips) ───────────────────────────────────────────────
interface Clip {
  folder: string;              // source subfolder (muscle group, Arabic)
  nameAr: string;              // = source filename (without .mp4)
  nameEn: string;
  category: ExerciseCategory;
  muscles: string[];           // Arabic tags, shown raw in the UI
  slug: string;                // ascii, for Cloudinary public_id + externalId
}

const BI = ["باي"], TRI = ["تراي"], CHEST = ["صدر"], GL = ["مؤخرة"];

const CLIPS: Clip[] = [
  // باي → biceps
  { folder: "باي", nameAr: "باي بار Z", nameEn: "EZ-Bar Curl", category: "biceps", muscles: BI, slug: "bi-01" },
  { folder: "باي", nameAr: "باي بار قبضة ضيقة", nameEn: "Close-Grip Barbell Curl", category: "biceps", muscles: BI, slug: "bi-02" },
  { folder: "باي", nameAr: "باي بار قبضة واسعة", nameEn: "Wide-Grip Barbell Curl", category: "biceps", muscles: BI, slug: "bi-03" },
  { folder: "باي", nameAr: "باي بار", nameEn: "Barbell Curl", category: "biceps", muscles: BI, slug: "bi-04" },
  { folder: "باي", nameAr: "باي دمبل 3", nameEn: "Dumbbell Curl", category: "biceps", muscles: BI, slug: "bi-05" },
  { folder: "باي", nameAr: "باي دمبل بالإيدين مع بعض", nameEn: "Two-Arm Dumbbell Curl", category: "biceps", muscles: BI, slug: "bi-06" },
  { folder: "باي", nameAr: "باي دمبل بالتبادل واقف 2", nameEn: "Standing Alternating Dumbbell Curl 2", category: "biceps", muscles: BI, slug: "bi-07" },
  { folder: "باي", nameAr: "باي دمبل بالتبادل واقف", nameEn: "Standing Alternating Dumbbell Curl", category: "biceps", muscles: BI, slug: "bi-08" },
  { folder: "باي", nameAr: "باي دمبل على بنش مائل", nameEn: "Incline Dumbbell Curl", category: "biceps", muscles: BI, slug: "bi-09" },
  { folder: "باي", nameAr: "باي سكوت بالبار Z", nameEn: "EZ-Bar Preacher Curl", category: "biceps", muscles: BI, slug: "bi-10" },
  { folder: "باي", nameAr: "باي سكوت بالماكينة", nameEn: "Machine Preacher Curl", category: "biceps", muscles: BI, slug: "bi-11" },
  { folder: "باي", nameAr: "باي كابل بالبار 2", nameEn: "Cable Curl (Straight Bar) 2", category: "biceps", muscles: BI, slug: "bi-12" },
  { folder: "باي", nameAr: "باي كابل بالبار", nameEn: "Cable Curl (Straight Bar)", category: "biceps", muscles: BI, slug: "bi-13" },
  { folder: "باي", nameAr: "باي كابل بذراع واحدة", nameEn: "Single-Arm Cable Curl", category: "biceps", muscles: BI, slug: "bi-14" },
  { folder: "باي", nameAr: "باي كابل عالي", nameEn: "High Cable Curl", category: "biceps", muscles: BI, slug: "bi-15" },
  { folder: "باي", nameAr: "سبايدر كيرل بالبار", nameEn: "Spider Curl (Barbell)", category: "biceps", muscles: BI, slug: "bi-16" },
  { folder: "باي", nameAr: "كونسنتريشن كيرل", nameEn: "Concentration Curl", category: "biceps", muscles: BI, slug: "bi-17" },
  { folder: "باي", nameAr: "هامر دمبل", nameEn: "Hammer Curl", category: "biceps", muscles: ["باي", "ساعد"], slug: "bi-18" },
  { folder: "باي", nameAr: "هامر كابل بالحبل", nameEn: "Rope Hammer Cable Curl", category: "biceps", muscles: ["باي", "ساعد"], slug: "bi-19" },

  // تراي → triceps
  { folder: "تراي", nameAr: "بنش برس قبضة ضيقة", nameEn: "Close-Grip Bench Press", category: "triceps", muscles: ["تراي", "صدر"], slug: "tri-01" },
  { folder: "تراي", nameAr: "تراي دمبل خلف الراس بالإيدين", nameEn: "Two-Arm Overhead Dumbbell Extension", category: "triceps", muscles: TRI, slug: "tri-02" },
  { folder: "تراي", nameAr: "تراي دمبل خلف الراس بذراع واحدة", nameEn: "Single-Arm Overhead Dumbbell Extension", category: "triceps", muscles: TRI, slug: "tri-03" },
  { folder: "تراي", nameAr: "تراي كابل بالبار", nameEn: "Triceps Pushdown (Bar)", category: "triceps", muscles: TRI, slug: "tri-04" },
  { folder: "تراي", nameAr: "تراي كابل بالحبل 2", nameEn: "Triceps Rope Pushdown 2", category: "triceps", muscles: TRI, slug: "tri-05" },
  { folder: "تراي", nameAr: "تراي كابل بالحبل", nameEn: "Triceps Rope Pushdown", category: "triceps", muscles: TRI, slug: "tri-06" },
  { folder: "تراي", nameAr: "تراي كابل قبضة عكسية", nameEn: "Reverse-Grip Triceps Pushdown", category: "triceps", muscles: TRI, slug: "tri-07" },
  { folder: "تراي", nameAr: "تراي كابل وانت راكع", nameEn: "Kneeling Cable Triceps Extension", category: "triceps", muscles: TRI, slug: "tri-08" },
  { folder: "تراي", nameAr: "ديبس بالماكينة", nameEn: "Machine Dips", category: "triceps", muscles: ["تراي", "صدر"], slug: "tri-09" },
  { folder: "تراي", nameAr: "ديبس على البنش", nameEn: "Bench Dips", category: "triceps", muscles: TRI, slug: "tri-10" },
  { folder: "تراي", nameAr: "ديبس على المتوازي", nameEn: "Parallel Bar Dips", category: "triceps", muscles: ["تراي", "صدر"], slug: "tri-11" },
  { folder: "تراي", nameAr: "سكال كراشر بالبار Z", nameEn: "EZ-Bar Skull Crusher", category: "triceps", muscles: TRI, slug: "tri-12" },
  { folder: "تراي", nameAr: "سكال كراشر بالدمبل", nameEn: "Dumbbell Skull Crusher", category: "triceps", muscles: TRI, slug: "tri-13" },
  { folder: "تراي", nameAr: "سكال كراشر على بنش مائل", nameEn: "Incline Skull Crusher", category: "triceps", muscles: TRI, slug: "tri-14" },
  { folder: "تراي", nameAr: "ضغط دايموند", nameEn: "Diamond Push-Up", category: "triceps", muscles: ["تراي", "صدر"], slug: "tri-15" },
  { folder: "تراي", nameAr: "ضغط قبضة ضيقة", nameEn: "Close-Grip Push-Up", category: "triceps", muscles: ["تراي", "صدر"], slug: "tri-16" },
  { folder: "تراي", nameAr: "كيك باك دمبل", nameEn: "Dumbbell Triceps Kickback", category: "triceps", muscles: TRI, slug: "tri-17" },

  // رجل أمامية → legs (quads)
  { folder: "رجل أمامية", nameAr: "باك سكوات", nameEn: "Back Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-01" },
  { folder: "رجل أمامية", nameAr: "بلغاري سبليت سكوات بالدمبل", nameEn: "Dumbbell Bulgarian Split Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-02" },
  { folder: "رجل أمامية", nameAr: "بلغاري سبليت سكوات", nameEn: "Bulgarian Split Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-03" },
  { folder: "رجل أمامية", nameAr: "جلوس على الحائط", nameEn: "Wall Sit", category: "legs", muscles: ["رجل أمامية"], slug: "quad-04" },
  { folder: "رجل أمامية", nameAr: "جوبلت سكوات", nameEn: "Goblet Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-05" },
  { folder: "رجل أمامية", nameAr: "سكوات بوزن الجسم", nameEn: "Bodyweight Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-06" },
  { folder: "رجل أمامية", nameAr: "سومو سكوات بالدمبل", nameEn: "Dumbbell Sumo Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة", "داخل الفخذ"], slug: "quad-07" },
  { folder: "رجل أمامية", nameAr: "صعود على البنش", nameEn: "Step-Up", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-08" },
  { folder: "رجل أمامية", nameAr: "ضم الفخد بالماكينة", nameEn: "Hip Adduction Machine", category: "legs", muscles: ["داخل الفخذ"], slug: "quad-09" },
  { folder: "رجل أمامية", nameAr: "طعن", nameEn: "Lunge", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-10" },
  { folder: "رجل أمامية", nameAr: "فرونت سكوات", nameEn: "Front Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-11" },
  { folder: "رجل أمامية", nameAr: "ليج اكستنشن", nameEn: "Leg Extension", category: "legs", muscles: ["رجل أمامية"], slug: "quad-12" },
  { folder: "رجل أمامية", nameAr: "ليج برس", nameEn: "Leg Press", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-13" },
  { folder: "رجل أمامية", nameAr: "هاك سكوات", nameEn: "Hack Squat", category: "legs", muscles: ["رجل أمامية", "مؤخرة"], slug: "quad-14" },

  // رجل خلفية → legs (hamstrings)
  { folder: "رجل خلفية", nameAr: "جود مورنينج بالبار", nameEn: "Barbell Good Morning", category: "legs", muscles: ["رجل خلفية", "أسفل الظهر", "مؤخرة"], slug: "ham-01" },
  { folder: "رجل خلفية", nameAr: "ديدلفت بالبار للأرجل", nameEn: "Barbell Deadlift (Hamstrings)", category: "legs", muscles: ["رجل خلفية", "مؤخرة"], slug: "ham-02" },
  { folder: "رجل خلفية", nameAr: "رومانيان ديدلفت بالبار 2", nameEn: "Romanian Deadlift 2", category: "legs", muscles: ["رجل خلفية", "مؤخرة"], slug: "ham-03" },
  { folder: "رجل خلفية", nameAr: "رومانيان ديدلفت بالبار", nameEn: "Romanian Deadlift", category: "legs", muscles: ["رجل خلفية", "مؤخرة"], slug: "ham-04" },
  { folder: "رجل خلفية", nameAr: "رومانيان ديدلفت برجل واحدة", nameEn: "Single-Leg Romanian Deadlift", category: "legs", muscles: ["رجل خلفية", "مؤخرة"], slug: "ham-05" },
  { folder: "رجل خلفية", nameAr: "ليج كيرل نايم", nameEn: "Lying Leg Curl", category: "legs", muscles: ["رجل خلفية"], slug: "ham-06" },
  { folder: "رجل خلفية", nameAr: "ليج كيرل واقف", nameEn: "Standing Leg Curl", category: "legs", muscles: ["رجل خلفية"], slug: "ham-07" },

  // سمانة → legs (calves)
  { folder: "سمانة", nameAr: "رفع سمانة جالس بالطارة", nameEn: "Seated Calf Raise (Machine)", category: "legs", muscles: ["سمانة"], slug: "calf-01" },
  { folder: "سمانة", nameAr: "رفع سمانة واقف", nameEn: "Standing Calf Raise", category: "legs", muscles: ["سمانة"], slug: "calf-02" },

  // صدر → chest
  { folder: "صدر", nameAr: "بنش برس عالي بالبار", nameEn: "Incline Barbell Bench Press", category: "chest", muscles: ["صدر", "كتف", "تراي"], slug: "chest-01" },
  { folder: "صدر", nameAr: "بنش برس مستوي بالبار", nameEn: "Flat Barbell Bench Press", category: "chest", muscles: ["صدر", "تراي", "كتف"], slug: "chest-02" },
  { folder: "صدر", nameAr: "بيك ديك", nameEn: "Pec Deck", category: "chest", muscles: CHEST, slug: "chest-03" },
  { folder: "صدر", nameAr: "تفتيح دمبل مستوي", nameEn: "Flat Dumbbell Fly", category: "chest", muscles: CHEST, slug: "chest-04" },
  { folder: "صدر", nameAr: "تفتيح صدر بالماكينة", nameEn: "Machine Chest Fly", category: "chest", muscles: CHEST, slug: "chest-05" },
  { folder: "صدر", nameAr: "ضغط 2", nameEn: "Push-Up 2", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-06" },
  { folder: "صدر", nameAr: "ضغط بأيدي واسعة", nameEn: "Wide-Grip Push-Up", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-07" },
  { folder: "صدر", nameAr: "ضغط دمبل عالي", nameEn: "Incline Dumbbell Press", category: "chest", muscles: ["صدر", "كتف", "تراي"], slug: "chest-08" },
  { folder: "صدر", nameAr: "ضغط دمبل مستوي بقبضة ضيقة", nameEn: "Close-Grip Flat Dumbbell Press", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-09" },
  { folder: "صدر", nameAr: "ضغط عادي", nameEn: "Push-Up", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-10" },
  { folder: "صدر", nameAr: "ضغط على الركب", nameEn: "Knee Push-Up", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-11" },
  { folder: "صدر", nameAr: "ضغط مائل على البنش", nameEn: "Incline Push-Up", category: "chest", muscles: CHEST, slug: "chest-12" },
  { folder: "صدر", nameAr: "ضغط مقلوب والرجل على البنش", nameEn: "Decline Push-Up (Feet on Bench)", category: "chest", muscles: ["صدر", "تراي"], slug: "chest-13" },
  { folder: "صدر", nameAr: "كروس اوفر سفلي", nameEn: "Low Cable Crossover", category: "chest", muscles: CHEST, slug: "chest-14" },
  { folder: "صدر", nameAr: "كروس اوفر عالي", nameEn: "High Cable Crossover", category: "chest", muscles: CHEST, slug: "chest-15" },

  // ظهر → back
  { folder: "ظهر", nameAr: "تجديف T-bar", nameEn: "T-Bar Row", category: "back", muscles: ["ظهر", "باي"], slug: "back-01" },
  { folder: "ظهر", nameAr: "تجديف بالبار 1", nameEn: "Barbell Row 1", category: "back", muscles: ["ظهر", "باي"], slug: "back-02" },
  { folder: "ظهر", nameAr: "تجديف بالبار 2", nameEn: "Barbell Row 2", category: "back", muscles: ["ظهر", "باي"], slug: "back-03" },
  { folder: "ظهر", nameAr: "تجديف بالحلقات", nameEn: "Ring Row", category: "back", muscles: ["ظهر", "باي"], slug: "back-04" },
  { folder: "ظهر", nameAr: "تجديف بالفوطة على الباب", nameEn: "Door Towel Row", category: "back", muscles: ["ظهر", "باي"], slug: "back-05" },
  { folder: "ظهر", nameAr: "تجديف دمبل بذراع واحدة", nameEn: "Single-Arm Dumbbell Row", category: "back", muscles: ["ظهر", "باي"], slug: "back-06" },
  { folder: "ظهر", nameAr: "تجديف دمبل على بنش مائل", nameEn: "Incline Dumbbell Row", category: "back", muscles: ["ظهر", "باي"], slug: "back-07" },
  { folder: "ظهر", nameAr: "تجديف معكوس تحت الترابيزة", nameEn: "Inverted Row (Under Table)", category: "back", muscles: ["ظهر", "باي"], slug: "back-08" },
  { folder: "ظهر", nameAr: "تجديف معكوس على العقلة", nameEn: "Inverted Row (Bar)", category: "back", muscles: ["ظهر", "باي"], slug: "back-09" },
  { folder: "ظهر", nameAr: "ديدلفت بالبار", nameEn: "Barbell Deadlift", category: "back", muscles: ["ظهر", "رجل خلفية", "مؤخرة"], slug: "back-10" },
  { folder: "ظهر", nameAr: "سحب أمامي بالكابل", nameEn: "Lat Pulldown", category: "back", muscles: ["ظهر", "باي"], slug: "back-11" },
  { folder: "ظهر", nameAr: "سحب أمامي واسع", nameEn: "Wide-Grip Lat Pulldown", category: "back", muscles: ["ظهر", "باي"], slug: "back-12" },
  { folder: "ظهر", nameAr: "سحب كابل بذراع واحدة", nameEn: "Single-Arm Cable Pulldown", category: "back", muscles: ["ظهر", "باي"], slug: "back-13" },
  { folder: "ظهر", nameAr: "سوبرمان", nameEn: "Superman", category: "back", muscles: ["أسفل الظهر"], slug: "back-14" },
  { folder: "ظهر", nameAr: "عقلة قبضة ضيقة", nameEn: "Close-Grip Pull-Up", category: "back", muscles: ["ظهر", "باي"], slug: "back-15" },
  { folder: "ظهر", nameAr: "عقلة قبضة عكسية", nameEn: "Chin-Up (Reverse Grip)", category: "back", muscles: ["ظهر", "باي"], slug: "back-16" },
  { folder: "ظهر", nameAr: "عقلة واسعة", nameEn: "Wide-Grip Pull-Up", category: "back", muscles: ["ظهر", "باي"], slug: "back-17" },
  { folder: "ظهر", nameAr: "عقلة", nameEn: "Pull-Up", category: "back", muscles: ["ظهر", "باي"], slug: "back-18" },
  { folder: "ظهر", nameAr: "هايبر اكستنشن", nameEn: "Hyperextension", category: "back", muscles: ["أسفل الظهر", "مؤخرة", "رجل خلفية"], slug: "back-19" },

  // كتف → shoulders
  { folder: "كتف", nameAr: "أرنولد برس", nameEn: "Arnold Press", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-01" },
  { folder: "كتف", nameAr: "بايك بوش اب", nameEn: "Pike Push-Up", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-02" },
  { folder: "كتف", nameAr: "رفرفة أمامي بالدمبل", nameEn: "Dumbbell Front Raise", category: "shoulders", muscles: ["كتف أمامي"], slug: "sh-03" },
  { folder: "كتف", nameAr: "رفرفة أمامي بالكابل", nameEn: "Cable Front Raise", category: "shoulders", muscles: ["كتف أمامي"], slug: "sh-04" },
  { folder: "كتف", nameAr: "رفرفة جانبي بالدمبل", nameEn: "Dumbbell Lateral Raise", category: "shoulders", muscles: ["كتف جانبي"], slug: "sh-05" },
  { folder: "كتف", nameAr: "رفرفة جانبي بالكابل", nameEn: "Cable Lateral Raise", category: "shoulders", muscles: ["كتف جانبي"], slug: "sh-06" },
  { folder: "كتف", nameAr: "رفرفة جانبي بالماكينة", nameEn: "Machine Lateral Raise", category: "shoulders", muscles: ["كتف جانبي"], slug: "sh-07" },
  { folder: "كتف", nameAr: "رفرفة جانبي على بنش مائل", nameEn: "Incline Lateral Raise", category: "shoulders", muscles: ["كتف جانبي"], slug: "sh-08" },
  { folder: "كتف", nameAr: "رفرفة خلفي بالدمبل واقف", nameEn: "Standing Dumbbell Rear Delt Raise", category: "shoulders", muscles: ["كتف خلفي"], slug: "sh-09" },
  { folder: "كتف", nameAr: "رفرفة خلفي بالدمبل", nameEn: "Bent-Over Dumbbell Rear Delt Raise", category: "shoulders", muscles: ["كتف خلفي"], slug: "sh-10" },
  { folder: "كتف", nameAr: "رفرفة خلفي بالكابل", nameEn: "Cable Rear Delt Fly", category: "shoulders", muscles: ["كتف خلفي"], slug: "sh-11" },
  { folder: "كتف", nameAr: "رفرفة خلفي بالماكينة", nameEn: "Reverse Pec Deck", category: "shoulders", muscles: ["كتف خلفي"], slug: "sh-12" },
  { folder: "كتف", nameAr: "رفرفة خلفي على بنش مائل", nameEn: "Incline Rear Delt Raise", category: "shoulders", muscles: ["كتف خلفي"], slug: "sh-13" },
  { folder: "كتف", nameAr: "سحب عالي بالبار", nameEn: "Barbell Upright Row", category: "shoulders", muscles: ["كتف", "ترابيس"], slug: "sh-14" },
  { folder: "كتف", nameAr: "سحب عالي بالكابل", nameEn: "Cable Upright Row", category: "shoulders", muscles: ["كتف", "ترابيس"], slug: "sh-15" },
  { folder: "كتف", nameAr: "ضغط كتف بالبار جالس", nameEn: "Seated Barbell Shoulder Press", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-16" },
  { folder: "كتف", nameAr: "ضغط كتف بالبار واقف", nameEn: "Standing Barbell Overhead Press", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-17" },
  { folder: "كتف", nameAr: "ضغط كتف بالماكينة", nameEn: "Machine Shoulder Press", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-18" },
  { folder: "كتف", nameAr: "ضغط كتف دمبل جالس", nameEn: "Seated Dumbbell Shoulder Press", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-19" },
  { folder: "كتف", nameAr: "ضغط وقوف على الإيدين على الحائط", nameEn: "Wall Handstand Push-Up", category: "shoulders", muscles: ["كتف", "تراي"], slug: "sh-20" },
  { folder: "كتف", nameAr: "فيس بول", nameEn: "Face Pull", category: "shoulders", muscles: ["كتف خلفي", "ترابيس"], slug: "sh-21" },

  // مؤخرة → glutes
  { folder: "مؤخرة", nameAr: "جلوت بريدج", nameEn: "Glute Bridge", category: "glutes", muscles: ["مؤخرة", "رجل خلفية"], slug: "glute-01" },
  { folder: "مؤخرة", nameAr: "رفع رجل جانبي نايم", nameEn: "Lying Side Leg Raise", category: "glutes", muscles: ["مؤخرة", "خارج الفخذ"], slug: "glute-02" },
  { folder: "مؤخرة", nameAr: "ركلة خلفية بالكابل", nameEn: "Cable Glute Kickback", category: "glutes", muscles: GL, slug: "glute-03" },
  { folder: "مؤخرة", nameAr: "ركلة خلفية على الأربع", nameEn: "Quadruped Glute Kickback", category: "glutes", muscles: GL, slug: "glute-04" },
  { folder: "مؤخرة", nameAr: "فتح الفخد بالماكينة", nameEn: "Hip Abduction Machine", category: "glutes", muscles: ["مؤخرة", "خارج الفخذ"], slug: "glute-05" },
  { folder: "مؤخرة", nameAr: "مشي جانبي بالأستك", nameEn: "Banded Lateral Walk", category: "glutes", muscles: ["مؤخرة", "خارج الفخذ"], slug: "glute-06" },
  { folder: "مؤخرة", nameAr: "هيب ثرست بالبار", nameEn: "Barbell Hip Thrust", category: "glutes", muscles: ["مؤخرة", "رجل خلفية"], slug: "glute-07" },
];

const SOURCE_ROOT = resolve(process.cwd(), "تمارين fitxnet - علامة Fitxnet");

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const limitArg = process.argv.indexOf("--limit");
  const limit = limitArg >= 0 ? Number(process.argv[limitArg + 1]) : Infinity;
  const items = CLIPS.slice(0, limit);

  // Validate: unique slugs/names, files present.
  const slugs = new Set<string>();
  const names = new Set<string>();
  let missing = 0;
  for (const c of CLIPS) {
    if (slugs.has(c.slug)) throw new Error(`Duplicate slug: ${c.slug}`);
    slugs.add(c.slug);
    if (names.has(c.nameAr)) throw new Error(`Duplicate nameAr: ${c.nameAr}`);
    names.add(c.nameAr);
    const p = join(SOURCE_ROOT, c.folder, `${c.nameAr}.mp4`);
    if (!existsSync(p)) { console.warn(`  MISSING FILE: ${p}`); missing++; }
  }
  const byCat: Record<string, number> = {};
  for (const c of CLIPS) byCat[c.category] = (byCat[c.category] ?? 0) + 1;
  console.log(`Total clips: ${CLIPS.length}  | processing: ${items.length}  | missing files: ${missing}`);
  console.log("Category breakdown:", byCat);

  if (dryRun) {
    console.log("\nSample:");
    for (const c of items.slice(0, 8)) {
      console.log(`  [${c.category}] ${c.nameAr}  →  ${c.nameEn}  | muscles=${c.muscles.join("، ")}`);
    }
    console.log("\n--dry-run: no uploads, no DB writes.");
    process.exit(missing > 0 ? 1 : 0);
  }
  if (missing > 0) throw new Error(`${missing} source file(s) missing — aborting before any write.`);

  await ensureMongoUriResolvable();
  const { connectToDatabase } = await import("@/lib/db");
  const { Exercise } = await import("@/models/Exercise");
  await connectToDatabase();

  let created = 0, updated = 0, failed = 0;
  for (const [i, c] of items.entries()) {
    const filePath = join(SOURCE_ROOT, c.folder, `${c.nameAr}.mp4`);
    const externalId = `fitxnet-${c.slug}`;
    const sizeMb = (statSync(filePath).size / 1048576).toFixed(2);
    try {
      process.stdout.write(`(${i + 1}/${items.length}) ${c.nameAr} [${sizeMb}MB] uploading... `);
      const { url, publicId } = await uploadVideo(filePath, externalId);
      const res = await Exercise.updateOne(
        { importSource: "fitxnet", externalId },
        {
          $set: {
            nameAr: c.nameAr,
            nameEn: c.nameEn,
            category: c.category,
            targetMuscles: c.muscles,
            videoUrl: url,
            videoPublicId: publicId,
            isSystemExercise: true,
            createdByCoach: null,
            importSource: "fitxnet",
            externalId,
          },
        },
        { upsert: true },
      );
      if (res.upsertedCount) { created++; console.log("created"); }
      else if (res.modifiedCount) { updated++; console.log("updated"); }
      else console.log("unchanged");
    } catch (e) {
      failed++;
      console.log(`FAILED: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`\nDone. created=${created} updated=${updated} failed=${failed}`);
  const mongoose = (await import("mongoose")).default;
  await mongoose.connection.close();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Import failed:", err);
  process.exit(1);
});
