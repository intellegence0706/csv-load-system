import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import Sidebar from "@/components/layout/Sidebar";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
    RadarChart,
    Radar,
    PolarGrid,
    PolarAngleAxis,
    Legend,
    ResponsiveContainer,
} from "recharts";


type JsonMap = Record<string, number | string | null | undefined>;
type JsonbRow = { id: string; customer_id: string; type?: string | null; data: JsonMap };
type Customer = {
    id: string;
    external_id: string;
    name: string;
    email: string | null;
    issuer: string | null;
    prefecture: string | null;
    application_date: string | null;
};

const JP_KEYS = ["総合", "ケア", "ワンカラー", "タイム"] as const;
type AxisKey = (typeof JP_KEYS)[number];

const Card: React.FC<{ title?: string; children: React.ReactNode; className?: string }> = ({
    title,
    children,
    className = "",
}) => (
    <div className={`rounded-2xl border bg-white shadow-sm ${className}`}>
        {title && <div className="border-b px-4 py-2 text-sm font-semibold">{title}</div>}
        <div className="p-4">{children}</div>
    </div>
);

const Chip: React.FC<{ tone?: "info" | "success" | "danger" | "muted"; children: React.ReactNode }> = ({
    tone = "muted",
    children,
}) => {
    const toneMap = {
        info: "bg-sky-50 text-sky-700 border border-sky-100",
        success: "bg-emerald-50 text-emerald-700 border border-emerald-100",
        danger: "bg-rose-50 text-rose-700 border border-rose-100",
        muted: "bg-slate-100 text-slate-700 border border-slate-200",
    } as const;
    return <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs ${toneMap[tone]}`}>{children}</span>;
};

/** ---------- Helpers ---------- */
function num(v: unknown): number | null {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) return Number(v);
    return null;
}

function sumKeys(data?: JsonMap, keys: AxisKey[] = [...JP_KEYS]): number {
    if (!data) return 0;
    return keys.reduce((acc, k) => {
        const v = num(data[k]);
        return acc + (v ?? 0);
    }, 0);
}

function rankFromScore(score: number, max: number) {
    // Simple tiering; tweak thresholds to your official spec if needed
    const pct = (score / max) * 100;
    if (pct >= 90) return "AAA";
    if (pct >= 80) return "AA";
    if (pct >= 70) return "A";
    if (pct >= 60) return "B";
    return "C";
}

function parseScoreFromString(scoreStr: string): number {
    if (!scoreStr) return 0;
    const match = scoreStr.match(/(\d+)\/(\d+)/);
    if (match) {
        return parseInt(match[1], 10);
    }
    return 0;
}

function parseTimeToSeconds(timeStr: string): number {
    if (!timeStr) return 0;
    const match = timeStr.match(/(\d+)分(\d+)秒/);
    if (match) {
        return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
    }
    return 0;
}

function formatTime(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}分${secs.toString().padStart(2, '0')}秒`;
}

function extractSubItem(key: string): string {
    return key.replace(/^\[.*?\] /, '').replace(/ \[^\s]*$/, '');
}

// Robust helpers for tolerant key extraction and numeric parsing across CSV variations
function firstNum(...vals: Array<unknown>): number {
    for (const v of vals) {
        const n = num(v);
        if (n !== null && n !== 0) return n;
        if (typeof v === "string") {
            const parsed = parseScoreFromString(v);
            if (parsed) return parsed;
        }
    }
    return 0;
}

function findNumByKeyIncludes(data: JsonMap | undefined, includesAll: string[]): number {
    if (!data) return 0;
    for (const [k, v] of Object.entries(data)) {
        if (includesAll.every(s => k.includes(s))) {
            const n = firstNum(v);
            if (n) return n;
        }
    }
    return 0;
}

function sumAllNumbers(data?: JsonMap): number {
    if (!data) return 0;
    let sum = 0;
    for (const v of Object.values(data)) {
        const n = num(v);
        if (n) sum += n;
    }
    return sum;
}

function textByKeyIncludes(data: JsonMap | undefined, includesAny: string[]): string {
    if (!data) return "";
    for (const [k, v] of Object.entries(data)) {
        if (includesAny.some(s => k.includes(s))) {
            if (typeof v === "string") return v;
        }
    }
    return "";
}

// ---- Time normalization helpers ----
function toHalfWidthDigits(s: string): string {
    return s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xFEE0));
}
function normalizeTimeString(s?: string): string {
    // Also strip full-width spaces explicitly
    return toHalfWidthDigits(String(s ?? "")).replace(/[\s\u3000]+/g, "");
}
function parseFlexibleTimeToSeconds(s?: string): number {
    const t = normalizeTimeString(s);
    if (!t) return 0;
    const m = t.match(/(\d+)分/);
    const sec = t.match(/(\d+)秒/);
    const mm = m ? parseInt(m[1], 10) : 0;
    const ss = sec ? parseInt(sec[1], 10) : 0;
    return mm * 60 + ss;
}

// Try to find a time-like string inside any JSON map value.
// Prefer strings that contain 秒; otherwise accept strings with only 分.
// Returns a normalized string like "73分50秒" or "73分".
function findTimeTextInData(data?: JsonMap): string {
    if (!data) return "";
    let bestOnlyMin: string | "" = "";
    for (const v of Object.values(data)) {
        if (typeof v !== "string") continue;
        const t = normalizeTimeString(v);

        const both = t.match(/(\d+)分(\d+)秒/);
        if (both) {
            const mm = parseInt(both[1], 10);
            const ss = parseInt(both[2], 10);
            return `${mm}分${ss}秒`;
        }
        const onlyM = t.match(/(\d+)分/);
        if (onlyM) {
            const mm = parseInt(onlyM[1], 10);
            bestOnlyMin = `${mm}分`;
        }
    }
    return bestOnlyMin;
}

// Derive a time string like "mm分ss秒" from keyed numeric entries (e.g., keys that include '分' or '秒')
function deriveTimeFromKeyedData(data?: JsonMap): string {
    if (!data) return "";
    let mm: number | null = null;
    let ss: number | null = null;
    for (const [k, v] of Object.entries(data)) {
        const key = String(k);
        const n = num(v);
        if (n === null) continue;
        if (key.includes("分") && !key.includes("秒")) {
            mm = n;
        } else if (key.includes("秒")) {
            ss = n;
        }
    }
    if (mm !== null && ss !== null) return `${mm}分${ss}秒`;
    if (mm !== null) return `${mm}分`;
    return "";
}

function rowsForTable(avg?: JsonMap, cur?: JsonMap, prev?: JsonMap) {
    return JP_KEYS.map((k) => {
        const avgV = num(avg?.[k]) ?? 0;
        const curV = num(cur?.[k]) ?? 0;
        const prevV = num(prev?.[k]) ?? null;
        const deltaAvg = curV - avgV;
        const deltaPrev = prevV !== null ? curV - prevV : null;
        return { key: k, avgV, curV, deltaAvg, deltaPrev };
    });
}

function radarDataFrom(json?: JsonMap, seriesKey?: "全国平均" | "今回", fallbackData?: JsonMap) {
    const data = json || fallbackData;
    if (!data || !seriesKey) return [];
    return JP_KEYS.map((k) => ({ name: k as string, [seriesKey]: num(data[k]) ?? 0 }));
}

function radarDataForCategory(category: string, currentData?: JsonMap, averageData?: JsonMap) {
    const categoryKeys = {
        care: ["ケア"],
        one_color: ["ワンカラー"],
        time: ["タイム"],
        overall: ["総合"]
    };

    const keys = categoryKeys[category as keyof typeof categoryKeys] || ["総合"];

    const result = [];
    for (const key of keys) {
        const currentVal = currentData ? num(currentData[key]) : 0;
        const averageVal = averageData ? num(averageData[key]) : 0;

        result.push({
            name: key,
            "全国平均": averageVal,
            "今回": currentVal
        });
    }

    return result;
}


export default function CustomerDetail() {
    const { id } = useParams<{ id: string }>();
    const { toast } = useToast();
    const [loading, setLoading] = useState(true);
    const [customer, setCustomer] = useState<Customer | null>(null);
    const [assessment, setAssessment] = useState<any | null>(null);
    const [prevAssessment, setPrevAssessment] = useState<any | null>(null);
    const [prevScoresByCategory, setPrevScoresByCategory] = useState<Record<string, Record<string, number>>>({});
    const [prevTotalScore, setPrevTotalScore] = useState<number>(0);

    // Datasets
    const [scoreCurrent, setScoreCurrent] = useState<JsonMap | undefined>();
    const [scorePrevious, setScorePrevious] = useState<JsonMap | undefined>();
    const [avgData, setAvgData] = useState<JsonMap | undefined>(); // 全国平均 (comparison.type = 'average')

    const [radarCurrent, setRadarCurrent] = useState<JsonMap | undefined>();
    const [radarAverage, setRadarAverage] = useState<JsonMap | undefined>();

    // Additional datasets for structured display
    const [careScores, setCareScores] = useState<JsonMap | undefined>();
    const [oneColorScores, setOneColorScores] = useState<JsonMap | undefined>();
    const [timeScores, setTimeScores] = useState<JsonMap | undefined>();

    // Additional datasets for detailed sections
    const [careEvaluationGraph, setCareEvaluationGraph] = useState<JsonMap | undefined>();
    const [careComparison, setCareComparison] = useState<JsonMap | undefined>();
    const [careRadarChart, setCareRadarChart] = useState<JsonMap | undefined>();
    const [oneColorEvaluationGraph, setOneColorEvaluationGraph] = useState<JsonMap | undefined>();
    const [oneColorComparison, setOneColorComparison] = useState<JsonMap | undefined>();
    const [oneColorRadarChart, setOneColorRadarChart] = useState<JsonMap | undefined>();
    const [timeEvaluationGraph, setTimeEvaluationGraph] = useState<JsonMap | undefined>();
    const [timeComparison, setTimeComparison] = useState<JsonMap | undefined>();
    const [timeRadarChart, setTimeRadarChart] = useState<JsonMap | undefined>();
    const [prevTimeRaw, setPrevTimeRaw] = useState<string>("");
    const [prevRatings, setPrevRatings] = useState<{ total?: string; care?: string; one_color?: string; time?: string }>({});
    const [prevTotalFromBlob, setPrevTotalFromBlob] = useState<number>(0);
    const [prevCareTotalFromBlob, setPrevCareTotalFromBlob] = useState<number>(0);
    const [prevOneColorTotalFromBlob, setPrevOneColorTotalFromBlob] = useState<number>(0);
    const [prevTimeTotalFromBlob, setPrevTimeTotalFromBlob] = useState<number>(0);

    const [curTotalFromBlob, setCurTotalFromBlob] = useState<number>(0);
    const [curCareFromBlob, setCurCareFromBlob] = useState<number>(0);
    const [curOneColorFromBlob, setCurOneColorFromBlob] = useState<number>(0);
    const [curTimeFromBlob, setCurTimeFromBlob] = useState<number>(0);
    const [currTimeRaw, setCurrTimeRaw] = useState<string>("");

    useEffect(() => {
        let alive = true;
        async function run() {
            if (!id) return;
            try {
                setLoading(true);

                const { data: cust, error: cErr } = await supabase.from("customers").select("*").eq("id", id).single();
                if (cErr) throw cErr;
                if (!alive) return;
                if (!cust) {
                    throw new Error("Customer not found");
                }
                setCustomer(cust as Customer);

                const { data: assessments, error: aErr } = await supabase
                    .from("assessments")
                    .select("*")
                    .eq("customer_id", id)
                    .eq("is_current", true);
                if (aErr) throw aErr;

                if (!assessments || assessments.length === 0) {
                    setScoreCurrent({});
                    setScorePrevious({});
                    return;
                }
                const assessment = assessments[0];
                setAssessment(assessment);
                console.log("Current assessment:", assessment);
                console.log("Assessment total_score:", assessment.total_score);
                console.log("Assessment total_rating:", assessment.total_rating);
                // Try to get scores from both the scores table and section_blobs
                const { data: scoreRows, error: sErr } = await supabase
                    .from("scores")
                    .select("*")
                    .eq("assessment_id", assessment.id);
                if (sErr) console.error("Scores table error:", sErr);

                // Also try to get scores from section_blobs
                const { data: blobRows, error: bErr } = await supabase
                    .from("section_blobs")
                    .select("*")
                    .eq("assessment_id", assessment.id)
                    .in("section", [
                        "score",
                        "care_score",
                        "one_color_score",
                        "time_score",
                        "time_both_hand",
                        "care_evaluation_graph",
                        "care_comparison",
                        "care_radar_chart",
                        "one_color_evaluation_graph",
                        "final_one_color_comparison",
                        "one_color_comparison",
                        "one_color_radar_chart",
                        "time_evaluation_graph",
                        "time_lapse_comparison",
                        "time_radar_chart"
                    ]);
                if (bErr) console.error("Section blobs error:", bErr);

                console.log("Score rows from scores table:", scoreRows);
                console.log("Blob rows from section_blobs:", blobRows);

                // 同一 assessment_id にぶら下がる「score.previous」から前回集計を直接抽出（CSV の“全国平均＝前回”）
                const scorePrevBlob = blobRows?.find((b: any) => b.section === "score" && b.subtype === "previous");
                const scoreCurBlob = blobRows?.find((b: any) => b.section === "score" && b.subtype === "current");

                // Category-specific previous blobs as secondary fallbacks
                const carePrevBlob = blobRows?.find((b: any) => b.section === "care_score" && b.subtype === "previous");
                const onePrevBlob = blobRows?.find((b: any) => b.section === "one_color_score" && (b.subtype === "previous" || b.subtype === "final"));
                const onePrevEvalBlob = blobRows?.find((b: any) => b.section === "one_color_evaluation_graph" && (b.subtype === "previous" || b.subtype === "final"));
                const onePrevRadarBlob = blobRows?.find((b: any) => b.section === "one_color_radar_chart" && b.subtype === "previous");
                const timePrevBlob = blobRows?.find((b: any) => (b.section === "time_score" || b.section === "time_both_hand") && (b.subtype === "previous" || b.subtype === "final"));
                const timePrevEvalBlob = blobRows?.find((b: any) => b.section === "time_evaluation_graph" && (b.subtype === "previous" || b.subtype === "final"));
                const timePrevLapseBlob = blobRows?.find((b: any) => b.section === "time_lapse_comparison" && b.subtype === "previous");

                const prevOverallFromBlob = firstNum(
                    findNumByKeyIncludes(scorePrevBlob?.data as JsonMap, ["総合", "スコア"]),
                    (scorePrevBlob?.data && num((scorePrevBlob.data as any)["総合"])) ?? 0
                );
                const prevCareFromBlob = firstNum(
                    findNumByKeyIncludes(scorePrevBlob?.data as JsonMap, ["ケア", "スコア"]),
                    findNumByKeyIncludes(carePrevBlob?.data as JsonMap, ["総合"]),
                    sumAllNumbers(carePrevBlob?.data as JsonMap)
                );
                const prevOneFromBlob = firstNum(
                    // Prefer direct previous "score" totals
                    findNumByKeyIncludes(scorePrevBlob?.data as JsonMap, ["ワンカラー", "スコア"]),
                    // Fallback to section totals labeled as 総合/合計 in one_color_score / evaluation / radar
                    findNumByKeyIncludes(onePrevBlob?.data as JsonMap, ["総合"]),
                    findNumByKeyIncludes(onePrevEvalBlob?.data as JsonMap, ["総合"]),
                    findNumByKeyIncludes(onePrevRadarBlob?.data as JsonMap, ["総合"]),
                    // Last resort: sum any numeric values present
                    sumAllNumbers(onePrevBlob?.data as JsonMap),
                    sumAllNumbers(onePrevEvalBlob?.data as JsonMap),
                    sumAllNumbers(onePrevRadarBlob?.data as JsonMap)
                );
                const prevTimeFromBlob = firstNum(
                    // Prefer direct previous "score" totals
                    findNumByKeyIncludes(scorePrevBlob?.data as JsonMap, ["タイム", "スコア"]),
                    findNumByKeyIncludes(timePrevBlob?.data as JsonMap, ["総合"]),
                    findNumByKeyIncludes(timePrevEvalBlob?.data as JsonMap, ["総合"]),
                    findNumByKeyIncludes(timePrevLapseBlob?.data as JsonMap, ["総合"]),
                    sumAllNumbers(timePrevBlob?.data as JsonMap),
                    sumAllNumbers(timePrevEvalBlob?.data as JsonMap),
                    sumAllNumbers(timePrevLapseBlob?.data as JsonMap)
                );

                // Previous time text: search widely across "previous/final" blobs and prefer one that contains 秒
                const prevTimeTextFromBlob =
                    // Prefer any explicit "mm分ss秒" strings
                    findTimeTextInData(scorePrevBlob?.data as JsonMap) ||
                    findTimeTextInData(timePrevBlob?.data as JsonMap) ||
                    findTimeTextInData(timePrevEvalBlob?.data as JsonMap) ||
                    findTimeTextInData(timePrevLapseBlob?.data as JsonMap) ||
                    findTimeTextInData(carePrevBlob?.data as JsonMap) ||
                    findTimeTextInData(onePrevBlob?.data as JsonMap) ||
                    findTimeTextInData(onePrevEvalBlob?.data as JsonMap) ||
                    findTimeTextInData(onePrevRadarBlob?.data as JsonMap) ||
                    // Fallback: derive from keyed numeric fields (…分 / …秒)
                    deriveTimeFromKeyedData(scorePrevBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(timePrevBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(timePrevEvalBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(timePrevLapseBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(carePrevBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(onePrevBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(onePrevEvalBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(onePrevRadarBlob?.data as JsonMap);

                // Current time text: search widely across "current" blobs
                const timeBothHandCur = blobRows?.find((b: any) => b.section === "time_both_hand" && b.subtype === "current");
                const timeEvalCur = blobRows?.find((b: any) => b.section === "time_evaluation_graph" && b.subtype === "current");
                const currTimeTextFromBlob =
                    // Prefer explicit text times first
                    findTimeTextInData(scoreCurBlob?.data as JsonMap) ||
                    findTimeTextInData(timeBothHandCur?.data as JsonMap) ||
                    findTimeTextInData(timeEvalCur?.data as JsonMap) ||
                    // Fallback: derive from keyed numeric fields
                    deriveTimeFromKeyedData(scoreCurBlob?.data as JsonMap) ||
                    deriveTimeFromKeyedData(timeBothHandCur?.data as JsonMap) ||
                    deriveTimeFromKeyedData(timeEvalCur?.data as JsonMap);

                if (currTimeTextFromBlob) setCurrTimeRaw(currTimeTextFromBlob);

                // Keep raw previous time text if present (e.g., "73分50秒")
                setPrevTimeRaw(prevTimeTextFromBlob || "");

                // Store previous totals (used as 全国平均)
                setPrevTotalFromBlob(prevOverallFromBlob || 0);
                setPrevCareTotalFromBlob(prevCareFromBlob || 0);
                setPrevOneColorTotalFromBlob(prevOneFromBlob || 0);
                setPrevTimeTotalFromBlob(prevTimeFromBlob || 0);

                // Set current time display from assessment data
                if (assessment?.total_time_minutes !== undefined && assessment?.total_time_seconds !== undefined) {
                    setCurrTimeRaw(`${assessment.total_time_minutes}分${assessment.total_time_seconds}秒`);
                }

                // Set current blob values for display
                setCurTotalFromBlob(assessment?.total_score || 0);
                setCurCareFromBlob(assessment?.care_score || 0);
                setCurOneColorFromBlob(assessment?.one_color_score || 0);
                setCurTimeFromBlob(assessment?.time_score || 0);

                // Ensure seconds are padded correctly in assessment data
                if (assessment && typeof assessment.total_time_seconds === 'string' && assessment.total_time_seconds.length === 1) {
                    assessment.total_time_seconds = assessment.total_time_seconds.padStart(2, '0');
                }

                // Update currTimeRaw with padded seconds
                if (assessment?.total_time_minutes !== undefined && assessment?.total_time_seconds !== undefined) {
                    setCurrTimeRaw(`${assessment.total_time_minutes}分${assessment.total_time_seconds}秒`);
                }
                const prevRatingTotalFromBlob = String((scorePrevBlob?.data as any)?.["総合評価"] || "");
                const prevRatingCareFromBlob = String((scorePrevBlob?.data as any)?.["ケア評価"] || "");
                const prevRatingOneFromBlob = String((scorePrevBlob?.data as any)?.["ワンカラー評価"] || "");
                const prevRatingTimeFromBlob = String((scorePrevBlob?.data as any)?.["タイム評価"] || "");
                if (prevRatingTotalFromBlob || prevRatingCareFromBlob || prevRatingOneFromBlob || prevRatingTimeFromBlob) {
                    setPrevRatings({
                        total: prevRatingTotalFromBlob || undefined,
                        care: prevRatingCareFromBlob || undefined,
                        one_color: prevRatingOneFromBlob || undefined,
                        time: prevRatingTimeFromBlob || undefined,
                    });
                }

                // Fallback: if 'score.previous' not found by assessment_id (or all zeros), try latest by customer_id
                if ((!scorePrevBlob || (!prevOverallFromBlob && !prevCareFromBlob && !prevOneFromBlob && !prevTimeFromBlob)) && id) {
                    const { data: fallbackPrevRows, error: fErr } = await supabase
                        .from("section_blobs")
                        .select("*")
                        .eq("customer_id", id)
                        .eq("section", "score")
                        .eq("subtype", "previous")
                        .order("created_at", { ascending: false })
                        .limit(1);
                    if (!fErr && fallbackPrevRows && fallbackPrevRows.length > 0) {
                        const fb: any = fallbackPrevRows[0];
                        const fbData: any = fb?.data || {};
                        const fbTotal = firstNum(
                            findNumByKeyIncludes(fbData, ["総合", "スコア"]),
                            fbData["総合"]
                        );
                        const fbCare = firstNum(
                            findNumByKeyIncludes(fbData, ["ケア", "スコア"]),
                            fbData["ケア"]
                        );
                        const fbOne = firstNum(
                            findNumByKeyIncludes(fbData, ["ワンカラー", "スコア"]),
                            fbData["ワンカラー"]
                        );
                        const fbTime = firstNum(
                            findNumByKeyIncludes(fbData, ["タイム", "スコア"]),
                            fbData["タイム"]
                        );
                        const fbTimeText = String(fbData["総合計タイム"] || "");

                        setPrevTotalFromBlob(fbTotal || 0);
                        setPrevCareTotalFromBlob(fbCare || 0);
                        setPrevOneColorTotalFromBlob(fbOne || 0);
                        setPrevTimeTotalFromBlob(fbTime || 0);
                        if (fbTimeText) setPrevTimeRaw(fbTimeText);

                        const prTotal = String(fbData["総合評価"] || "");
                        const prCare = String(fbData["ケア評価"] || "");
                        const prOne = String(fbData["ワンカラー評価"] || "");
                        const prTime = String(fbData["タイム評価"] || "");
                        if (prTotal || prCare || prOne || prTime) {
                            setPrevRatings((r) => ({
                                total: prTotal || r.total,
                                care: prCare || r.care,
                                one_color: prOne || r.one_color,
                                time: prTime || r.time,
                            }));
                        }
                    }
                }


                // Aggregate scores by category from scores table
                const scoresByCategory: Record<string, Record<string, number>> = {};
                scoreRows?.forEach((row) => {
                    if (!scoresByCategory[row.category]) {
                        scoresByCategory[row.category] = {};
                    }
                    scoresByCategory[row.category][row.sub_item] = row.score;
                });

                // Also try to get scores from section_blobs (normalize section keys => care/one_color/time/score)
                const sectionKeyMap: Record<string, string> = {
                    score: "score",
                    care_score: "care",
                    one_color_score: "one_color",
                    time_score: "time",
                    time_both_hand: "time",
                };
                blobRows?.forEach((row) => {
                    const normKey = sectionKeyMap[row.section] ?? row.section;
                    if (!scoresByCategory[normKey]) {
                        scoresByCategory[normKey] = {};
                    }
                    if (row.data && typeof row.data === "object") {
                        Object.entries(row.data).forEach(([key, value]) => {
                            if (typeof value === "number") {
                                scoresByCategory[normKey][key] = value;
                            } else if (typeof value === "string" && !isNaN(Number(value))) {
                                scoresByCategory[normKey][key] = Number(value);
                            }
                        });
                    }
                });

                // Debug: Check if we have the right section names
                console.log("Available sections in blobRows:", blobRows?.map(r => r.section));
                console.log("Scores by category structure:", scoresByCategory);

                // Extract detailed section data
                const sectionData: Record<string, JsonMap> = {};
                blobRows?.forEach((row) => {
                    if (row.data && typeof row.data === 'object') {
                        sectionData[row.section] = row.data as JsonMap;
                    }
                });

                // Debug: log the scores structure
                console.log("Scores by category:", scoresByCategory);
                console.log("Score rows:", scoreRows);
                console.log("Section data:", sectionData);

                // Debug: Check the actual data structure
                console.log("Scores by category keys:", Object.keys(scoresByCategory));
                console.log("Scores by category values:", Object.values(scoresByCategory));

                // Try to find the total score in different possible locations
                let totalScore = 0;
                if (scoresByCategory.score && scoresByCategory.score['総合 スコア']) {
                    totalScore = scoresByCategory.score['総合 スコア'];
                } else if (scoresByCategory.score && scoresByCategory.score['総合スコア']) {
                    totalScore = scoresByCategory.score['総合スコア'];
                } else if (scoresByCategory.score && scoresByCategory.score['総合']) {
                    totalScore = scoresByCategory.score['総合'];
                } else {
                    // Sum up all scores if we can't find a total
                    Object.values(scoresByCategory).forEach(category => {
                        Object.values(category).forEach(value => {
                            if (typeof value === 'number') {
                                totalScore += value;
                            }
                        });
                    });
                }

                console.log("Calculated total score:", totalScore);

                const cur = scoresByCategory;

                // Fetch previous assessment and data
                let prevAssessment: any = null;
                let prevScoreRows: any[] = [];
                let prevBlobRows: any[] = [];
                let prevScoresByCategory: Record<string, Record<string, number>> = {};
                let prevTotalScore: number = 0;

                const { data: prevAssessments } = await supabase
                    .from("assessments")
                    .select("*")
                    .eq("customer_id", id)
                    .eq("is_current", false)
                    .order("assessment_date", { ascending: false })
                    .limit(1);

                if (prevAssessments && prevAssessments.length > 0) {
                    prevAssessment = prevAssessments[0];
                    console.log("Previous assessment:", prevAssessment);

                    // Fetch previous scores
                    const { data: pScoreRows, error: pSErr } = await supabase
                        .from("scores")
                        .select("*")
                        .eq("assessment_id", prevAssessment.id);
                    if (pSErr) console.error("Previous scores error:", pSErr);
                    prevScoreRows = pScoreRows || [];

                    // Fetch previous blobs
                    const { data: pBlobRows, error: pBErr } = await supabase
                        .from("section_blobs")
                        .select("*")
                        .eq("customer_id", id)
                        .in("section", ["score", "care_score", "one_color_score", "time_score", "care_evaluation_graph", "care_comparison", "care_radar_chart", "one_color_evaluation_graph", "one_color_comparison", "one_color_radar_chart", "time_evaluation_graph", "time_lapse_comparison", "time_radar_chart"])
                        .lte("created_at", prevAssessment.assessment_date);
                    if (pBErr) console.error("Previous blobs error:", pBErr);
                    prevBlobRows = pBlobRows || [];

                    // Aggregate previous scores
                    prevScoreRows.forEach((row) => {
                        if (!prevScoresByCategory[row.category]) {
                            prevScoresByCategory[row.category] = {};
                        }
                        prevScoresByCategory[row.category][row.sub_item] = row.score;
                    });

                    prevBlobRows.forEach((row) => {
                        if (!prevScoresByCategory[row.section]) {
                            prevScoresByCategory[row.section] = {};
                        }
                        if (row.data && typeof row.data === 'object') {
                            Object.entries(row.data).forEach(([key, value]) => {
                                if (typeof value === 'number') {
                                    prevScoresByCategory[row.section][key] = value;
                                } else if (typeof value === 'string' && !isNaN(Number(value))) {
                                    prevScoresByCategory[row.section][key] = Number(value);
                                }
                            });
                        }
                    });

                    // Calculate previous total
                    prevTotalScore = num(prevAssessment.total_score) || 0;
                    if (prevTotalScore === 0) {
                        // Fallback sum
                        Object.values(prevScoresByCategory).forEach(category => {
                            Object.values(category).forEach(value => {
                                if (typeof value === 'number') {
                                    prevTotalScore += value;
                                }
                            });
                        });
                    }
                }

                const prev = {
                    assessment: prevAssessment,
                    scoresByCategory: prevScoresByCategory,
                    total_score: prevTotalScore
                };

                // Persist previous data into state so downstream memos render correctly
                setPrevAssessment(prev.assessment);
                setPrevScoresByCategory(prev.scoresByCategory);
                setPrevTotalScore(prev.total_score);

                // assessment テーブル側に評価ランクがあれば優先して prevRatings を上書き
                setPrevRatings((r) => ({
                    total: (prev.assessment?.total_rating as string) || r.total,
                    care: (prev.assessment?.care_rating as string) || r.care,
                    one_color: (prev.assessment?.one_color_rating as string) || r.one_color,
                    time: (prev.assessment?.time_rating as string) || r.time,
                }));

                // 前回 assessment 行が存在しない場合は、score.previous（同一 assessment_id）からフォールバック
                if ((!prev.assessment || !prev.total_score) && (typeof prevOverallFromBlob === "number")) {
                    setPrevTotalScore(prevOverallFromBlob || 0);
                    setPrevScoresByCategory({
                        care: { 総合: (prevCareFromBlob || 0) as number },
                        one_color: { 総合: (prevOneFromBlob || 0) as number },
                        time: { 総合: (prevTimeFromBlob || 0) as number },
                    } as any);
                }

                // 3) comparison: average - use section_blobs instead
                const { data: compRows, error: compErr } = await supabase
                    .from("section_blobs")
                    .select("*")
                    .eq("customer_id", id)
                    .eq("section", "comparison")
                    .eq("subtype", "average");
                if (compErr) console.error("Comparison rows error:", compErr);
                const avg = compRows?.[0] as JsonbRow | undefined;

                // 4) radar: current + average (we'll use comparison average as the average for radar too if radar average row doesn't exist)
                const { data: radarRows, error: rErr } = await supabase
                    .from("section_blobs")
                    .select("*")
                    .eq("assessment_id", assessment.id)
                    .in("section", ["radar_chart", "comparison"]);
                if (rErr) console.error("Radar rows error:", rErr);
                const rCur = radarRows?.find((r) => r.section === "radar_chart" && r.subtype === "current") as JsonbRow | undefined;
                const rAvg = radarRows?.find((r) => r.section === "radar_chart" && r.subtype === "average") as JsonbRow | undefined || avg; // fallback to comparison average
                console.log("Radar current:", rCur);
                console.log("Radar average:", rAvg);

                if (!alive) return;

                console.log("Assessment:", assessment);
                console.log("Average data:", avg?.data);

                // Create a flat structure for scoreCurrent
                const flatScores: JsonMap = {};
                Object.values(scoresByCategory).forEach(category => {
                    Object.entries(category).forEach(([key, value]) => {
                        flatScores[key] = value;
                    });
                });

                // Create flat structure for scorePrevious
                const flatPrevScores: JsonMap = {};
                if (prev) {
                    Object.values(prev.scoresByCategory).forEach(category => {
                        Object.entries(category).forEach(([key, value]) => {
                            flatPrevScores[key] = value;
                        });
                    });
                }

                // Ensure data is properly typed
                const safeAvgData = avg?.data || {};
                const safeRadarCurrent = rCur?.data || {};
                const safeRadarAverage = (rAvg as JsonbRow | undefined)?.data || {};

                setScoreCurrent(flatScores);
                setScorePrevious(flatPrevScores);
                setAvgData(safeAvgData);
                setRadarCurrent(safeRadarCurrent);
                setRadarAverage(safeRadarAverage);

                // Set structured scores for display
                setCareScores(scoresByCategory?.care || {});
                setOneColorScores(scoresByCategory?.one_color || {});
                setTimeScores(scoresByCategory?.time || {});

                // Set previous structured scores
                const prevCareScores = (prev?.scoresByCategory && prev.scoresByCategory["care"]) || {};
                const prevOneColorScores = (prev?.scoresByCategory && prev.scoresByCategory["one_color"]) || {};
                const prevTimeScores = (prev?.scoresByCategory && prev.scoresByCategory["time"]) || {};
                // Note: We might need state for these if used elsewhere, but for now calculate in memos

                // Set detailed section data (current only for now)
                setCareEvaluationGraph(sectionData?.care_evaluation_graph || {});
                setCareComparison(sectionData?.care_comparison || {});
                setCareRadarChart(sectionData?.care_radar_chart || {});
                setOneColorEvaluationGraph(sectionData?.one_color_evaluation_graph || {});
                setOneColorComparison(sectionData?.final_one_color_comparison || sectionData?.one_color_comparison || {});
                setOneColorRadarChart(sectionData?.one_color_radar_chart || {});
                setTimeEvaluationGraph(sectionData?.time_evaluation_graph || {});
                setTimeComparison(sectionData?.time_lapse_comparison || {});
                setTimeRadarChart(sectionData?.time_radar_chart || {});

            } catch (e: any) {
                toast({
                    variant: "destructive",
                    title: "読み込みに失敗しました",
                    description: e?.message ?? "Unknown error",
                });
            } finally {
                if (alive) setLoading(false);
            }
        }
        run();
        return () => {
            alive = false;
        };
    }, [id, toast]);

    // Derived totals / ranks
    const totalCur = useMemo(() => {
        // First try to get total score from the assessment data
        if (assessment) {
            const assessmentScore = num(assessment.total_score) || 0;
            console.log("Total score from assessment:", assessmentScore);
            return assessmentScore;
        }

        // Try to get total score from the score section
        if (scoreCurrent && typeof scoreCurrent === 'object') {
            const totalScore = num(scoreCurrent['総合 スコア']) || num(scoreCurrent['総合スコア']) || num(scoreCurrent['総合']) || 0;
            console.log("Total score from scoreCurrent:", totalScore);
            return totalScore;
        }

        // Fallback: Calculate total from all categories
        const careTotal = sumKeys(careScores) || 0;
        const oneColorTotal = sumKeys(oneColorScores) || 0;
        const timeTotal = sumKeys(timeScores) || 0;
        const total = careTotal + oneColorTotal + timeTotal;
        console.log("Total calculation fallback - care:", careTotal, "oneColor:", oneColorTotal, "time:", timeTotal, "total:", total);
        console.log("Individual scores - careScores:", careScores, "oneColorScores:", oneColorScores, "timeScores:", timeScores);
        return total;
    }, [assessment, scoreCurrent, careScores, oneColorScores, timeScores]);

    // Previous totals
    const prevCareTotal = useMemo(() => {
        // Prefer blob-derived "previous" total for 全国平均; fallback to aggregated previous scores
        if (prevCareTotalFromBlob) return prevCareTotalFromBlob;
        const scores = prevScoresByCategory.care || {};
        const direct = (num((scores as any)["総合"]) ?? num((scores as any)["総合 スコア"])) as number | null;
        if (direct !== null) return direct;
        return Object.values(scores).reduce((sum, val) => sum + (typeof val === 'number' ? val : 0), 0);
    }, [prevScoresByCategory, prevCareTotalFromBlob]);
    const prevOneColorTotal = useMemo(() => {
        if (prevOneColorTotalFromBlob) return prevOneColorTotalFromBlob;
        const scores = prevScoresByCategory.one_color || {};
        const direct = (num((scores as any)["総合"]) ?? num((scores as any)["総合 スコア"])) as number | null;
        if (direct !== null) return direct;
        return Object.values(scores).reduce((sum, val) => sum + (typeof val === 'number' ? val : 0), 0);
    }, [prevScoresByCategory, prevOneColorTotalFromBlob]);
    const prevTimeTotal = useMemo(() => {
        if (prevTimeTotalFromBlob) return prevTimeTotalFromBlob;
        const scores = prevScoresByCategory.time || {};
        const direct = (num((scores as any)["総合"]) ?? num((scores as any)["総合 スコア"])) as number | null;
        if (direct !== null) return direct;
        return Object.values(scores).reduce((sum, val) => sum + (typeof val === 'number' ? val : 0), 0);
    }, [prevScoresByCategory, prevTimeTotalFromBlob]);
    const totalPrev = useMemo(() => {
        if (prevTotalScore) return prevTotalScore;
        if (prevTotalFromBlob) return prevTotalFromBlob;

        // Sum of category totals from blob (ケア/ワンカラー/タイム) if available
        const blobCatSum = (prevCareTotalFromBlob || 0) + (prevOneColorTotalFromBlob || 0) + (prevTimeTotalFromBlob || 0);
        if (blobCatSum > 0) return blobCatSum;

        // Last resort: sum from aggregated previous category scores
        const calcSum = (prevCareTotal || 0) + (prevOneColorTotal || 0) + (prevTimeTotal || 0);
        if (calcSum > 0) return calcSum;

        return sumKeys(scorePrevious) || 0;
    }, [
        prevTotalScore,
        prevTotalFromBlob,
        prevCareTotalFromBlob,
        prevOneColorTotalFromBlob,
        prevTimeTotalFromBlob,
        prevCareTotal,
        prevOneColorTotal,
        prevTimeTotal,
        scorePrevious
    ]);

    const totalAvg = useMemo(() => {
        // 全国平均は前回（totalPrev）と同義
        return totalPrev;
    }, [totalPrev]);
    const maxByAxis = { 総合: 1320, ケア: 410, ワンカラー: 610, タイム: 300 } as Record<AxisKey, number>; // from the screenshot
    const totalMax = 1320;
    const totalRank = useMemo(() => {
        // First try to get rank from assessment data
        if (assessment && assessment.total_rating) {
            console.log("Rank from assessment rating:", assessment.total_rating);
            return assessment.total_rating;
        }

        // Fallback to calculated rank
        const calculatedRank = rankFromScore(totalCur, totalMax);
        console.log("Total rank calculation:", totalCur, "/", totalMax, "=", calculatedRank);
        return calculatedRank;
    }, [assessment, totalCur, totalMax]);

    // 下段用：タイムの所要時間テキスト（全国平均＝前回／今回）
    const prevTimeText = useMemo(() => {
        // Prefer CSV textual time; parse minutes/seconds flexibly and default seconds to 0 when omitted
        let seconds = 0;
        if (prevTimeRaw) seconds = parseFlexibleTimeToSeconds(prevTimeRaw);
        if (seconds === 0) {
            seconds = ((num(prevAssessment?.total_time_minutes) ?? 0) * 60) + (num(prevAssessment?.total_time_seconds) ?? 0);
        }
        return formatTime(seconds);
    }, [prevTimeRaw, prevAssessment]);

    const currTimeText = useMemo(() => {
        // Prefer CSV textual time if available, else use assessment-stored fields
        let seconds = 0;
        if (currTimeRaw) seconds = parseFlexibleTimeToSeconds(currTimeRaw);
        if (seconds === 0) {
            seconds = ((num(assessment?.total_time_minutes) ?? 0) * 60) + (num(assessment?.total_time_seconds) ?? 0);
        }
        return formatTime(seconds);
    }, [currTimeRaw, assessment]);

    // Force showing 秒 even if CSV provided minutes-only strings
    const prevTimeDisplay = useMemo(() => {
        let mins = 0;
        let secs = 0;
        if (prevTimeRaw) {
            const t = normalizeTimeString(prevTimeRaw);
            const m = t.match(/(\d+)分/);
            const s = t.match(/(\d+)秒/);
            mins = m ? parseInt(m[1], 10) : 0;
            secs = s ? parseInt(s[1], 10) : 0;
        } else if (prevAssessment) {
            mins = num(prevAssessment.total_time_minutes) ?? 0;
            secs = num(prevAssessment.total_time_seconds) ?? 0;
        }
        return `${mins}分${String(secs).padStart(2, '0')}秒`;
    }, [prevTimeRaw, prevAssessment]);

    const currTimeDisplay = useMemo(() => {
        let mins = 0;
        let secs = 0;
        if (currTimeRaw) {
            const t = normalizeTimeString(currTimeRaw);
            const m = t.match(/(\d+)分/);
            const s = t.match(/(\d+)秒/);
            mins = m ? parseInt(m[1], 10) : 0;
            secs = s ? parseInt(s[1], 10) : 0;
        } else if (assessment) {
            mins = num(assessment.total_time_minutes) ?? 0;
            secs = num(assessment.total_time_seconds) ?? 0;
        }
        return `${mins}分${String(secs).padStart(2, '0')}秒`;
    }, [currTimeRaw, assessment]);

    // Create structured data for display matching the expected format
    const structuredData = useMemo(() => {
        const rows: any[] = [];

        // 総合評価（全国平均＝前回）
        rows.push({
            key: "総合評価",
            denom: 1320,
            avg: { rating: prevRatings.total || (totalPrev > 0 ? rankFromScore(totalPrev, 1320) : "—"), score: totalPrev },
            prev: { rating: prevRatings.total || (totalPrev > 0 ? rankFromScore(totalPrev, 1320) : "—"), score: totalPrev },
            curr: { rating: (assessment?.total_rating as string) || totalRank, score: totalCur }
        });

        // 1 ケア（全国平均＝前回）
        const careCur = (num(scoreCurrent?.["ケア スコア"]) ?? num(scoreCurrent?.["ケア"]) ?? num(assessment?.care_score)) ?? 0;
        const carePrev = prevCareTotal || prevCareTotalFromBlob;
        rows.push({
            key: "ケア",
            denom: 410,
            avg: { rating: prevRatings.care || rankFromScore(carePrev, 410), score: carePrev },
            prev: { rating: prevRatings.care || rankFromScore(carePrev, 410), score: carePrev },
            curr: { rating: (assessment?.care_rating as string) || rankFromScore(careCur, 410), score: careCur }
        });

        // 2 ワンカラー（全国平均＝前回）
        const oneCur = (num(scoreCurrent?.["ワンカラー スコア"]) ?? num(scoreCurrent?.["ワンカラー"]) ?? num(assessment?.one_color_score)) ?? 0;
        const onePrev = prevOneColorTotal || prevOneColorTotalFromBlob;
        rows.push({
            key: "ワンカラー",
            denom: 610,
            avg: { rating: prevRatings.one_color || rankFromScore(onePrev, 610), score: onePrev },
            prev: { rating: prevRatings.one_color || rankFromScore(onePrev, 610), score: onePrev },
            curr: { rating: (assessment?.one_color_rating as string) || rankFromScore(oneCur, 610), score: oneCur }
        });

        // 3 タイム（全国平均＝前回）
        const timeCur = (num(scoreCurrent?.["タイム スコア"]) ?? num(scoreCurrent?.["タイム"]) ?? num(assessment?.time_score)) ?? 0;
        const timePrev = prevTimeTotal || prevTimeTotalFromBlob;
        rows.push({
            key: "タイム",
            denom: 300,
            avg: { rating: prevRatings.time || rankFromScore(timePrev, 300), score: timePrev },
            prev: { rating: prevRatings.time || rankFromScore(timePrev, 300), score: timePrev },
            curr: { rating: (assessment?.time_rating as string) || rankFromScore(timeCur, 300), score: timeCur }
        });

        return rows;
    }, [prevRatings, assessment, totalPrev, totalCur, totalRank, careScores, oneColorScores, timeScores, prevCareTotal, prevOneColorTotal, prevTimeTotal, prevCareTotalFromBlob, prevOneColorTotalFromBlob, prevTimeTotalFromBlob]);

    // Radar datasets for each category
    // 全国平均＝前回（CSV の score.previous または直近の非 current assessment）で統一して描画
    const prevAggData = useMemo(() => ({
        総合: totalPrev,
        ケア: prevCareTotal || prevCareTotalFromBlob,
        ワンカラー: prevOneColorTotal || prevOneColorTotalFromBlob,
        タイム: prevTimeTotal || prevTimeTotalFromBlob
    }), [
        totalPrev,
        prevCareTotal, prevOneColorTotal, prevTimeTotal,
        prevCareTotalFromBlob, prevOneColorTotalFromBlob, prevTimeTotalFromBlob
    ]);

    const overallRadarData = useMemo(() => {
        const a = radarDataFrom(prevAggData, "全国平均");
        const c = radarDataFrom(scoreCurrent || {}, "今回");
        // merge by name
        const map = new Map<string, any>();
        [...a, ...c].forEach((row) => {
            if (row && row.name) {
                const prev = map.get(row.name) || { name: row.name };
                map.set(row.name, { ...prev, ...row });
            }
        });
        return Array.from(map.values());
    }, [prevAggData, scoreCurrent]);

    const careRadarData = useMemo(() => {
        return radarDataForCategory("care", careScores, prevAggData);
    }, [careScores, prevAggData]);

    const oneColorRadarData = useMemo(() => {
        return radarDataForCategory("one_color", oneColorScores, prevAggData);
    }, [oneColorScores, prevAggData]);

    const timeRadarData = useMemo(() => {
        return radarDataForCategory("time", timeScores, prevAggData);
    }, [timeScores, prevAggData]);

    return (
        <div className="flex min-h-screen bg-[#faf7f6]">
            <Sidebar />

            <main className="flex-1">
                {/* Top ribbon (title & alert) */}
                <div className="mx-auto max-w-6xl px-3 py-4 md:px-6">
                    {/* Title area */}
                    <div className="mb-3 flex items-center justify-between">
                        <div className="flex flex-col gap-1">
                            <h1 className="text-base font-bold md:text-lg">基礎スキルチェック</h1>
                            <div className="text-xs text-slate-500">
                                受験者：{customer?.name ?? "—"}／受験ID：{customer?.external_id ?? "—"}
                            </div>
                        </div>
                        <Button variant="outline" size="sm">PDF</Button>
                    </div>

                    {/* Alert banner */}
                    <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] leading-5 text-rose-700">
                        この結果は練習中のスコアリングです（仮採点・参考値）<br />
                        本番スコアは検定センターでの正式採点により決定されます。ご了承ください。
                    </div>

                    {/* Summary strip */}
                    <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <Chip tone="muted">実施機関：{customer?.issuer ?? "—"}</Chip>
                        <Chip tone="muted">都道府県：{customer?.prefecture ?? "—"}</Chip>
                        <Chip tone="muted">受験日：{customer?.application_date ?? "—"}</Chip>
                    </div>

                    {/* Score headline */}
                    <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
                        <Card>
                            <div className="text-xs text-slate-500">スコア</div>
                            <div className="mt-1 flex items-baseline gap-2">
                                <div className="text-2xl font-bold text-rose-600">{totalCur}</div>
                                <div className="text-xs text-slate-400">/ {totalMax}</div>
                            </div>
                        </Card>
                        <Card>
                            <div className="text-xs text-slate-500">評価ランク</div>
                            <div className="mt-1 text-2xl font-bold text-rose-600">{totalRank}</div>
                        </Card>
                    </div>

                    {/* Tabs (総合/ケア/ワンカラー/タイム) */}
                    <div className="mb-3">
                        <Tabs defaultValue="overall">
                            <TabsList className="w-full justify-start">
                                <TabsTrigger value="overall">総合</TabsTrigger>
                                <TabsTrigger value="care">ケア</TabsTrigger>
                                <TabsTrigger value="onecolor">ワンカラー</TabsTrigger>
                                <TabsTrigger value="time">タイム</TabsTrigger>
                            </TabsList>

                            {/* 総合 */}
                            <TabsContent value="overall" className="mt-3">
                                {/* Comparison table */}
                                <Card>
                                    <div className="mb-3 flex items-center gap-2">
                                        <Chip tone="info">全国平均</Chip>
                                        <Chip tone="danger">今回</Chip>
                                    </div>

                                    <div className="w-full overflow-x-auto">
                                        <table className="w-full min-w-[880px] border-collapse text-sm">
                                            <thead>
                                                <tr className="text-slate-600">
                                                    <th className="w-32 border-b p-2 text-left">カテゴリー</th>
                                                    <th className="border-b bg-sky-50 p-2 text-center">全国平均<br />評価ランク</th>
                                                    <th className="border-b bg-sky-50 p-2 text-center">全国平均<br />スコア</th>
                                                    <th className="border-b bg-rose-50 p-2 text-center">今回<br />評価ランク</th>
                                                    <th className="border-b bg-rose-50 p-2 text-center">今回<br />スコア</th>
                                                    <th className="w-20 border-b p-2 text-center">比較<br />平均</th>
                                                    <th className="w-20 border-b p-2 text-center">比較<br />前回</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {structuredData.map((item) => {
                                                    const diffAvg = item.curr.score - item.avg.score;
                                                    const diffPrev = item.curr.score - item.prev.score;
                                                    const arrow = (d: number) => (d > 0 ? "↑" : d < 0 ? "↓" : "＝");
                                                    const cls = (d: number) =>
                                                        d > 0 ? "text-emerald-600" : d < 0 ? "text-rose-600" : "text-slate-500";
                                                    return (
                                                        <tr key={item.key} className="align-middle">
                                                            <td className="border-b p-2 font-medium">{item.key}</td>
                                                            <td className="border-b bg-sky-50 p-2 text-center">
                                                                <div className="font-semibold">{item.avg.rating}</div>
                                                            </td>
                                                            <td className="border-b bg-sky-50 p-2 text-center">
                                                                <div className="font-semibold">{item.avg.score} / {item.denom}</div>
                                                            </td>
                                                            <td className="border-b bg-rose-50 p-2 text-center">
                                                                <div className="font-semibold">{item.curr.rating}</div>
                                                            </td>
                                                            <td className="border-b bg-rose-50 p-2 text-center">
                                                                <div className="font-semibold text-rose-600">{item.curr.score} / {item.denom}</div>
                                                            </td>
                                                            <td className="border-b p-2 text-center">
                                                                <span className={cls(diffAvg)}>{arrow(diffAvg)}</span>
                                                            </td>
                                                            <td className="border-b p-2 text-center">
                                                                <span className={cls(diffPrev)}>{arrow(diffPrev)}</span>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                        {/* タイムの所要時間テキスト（表の下段に表示） */}
                                        <div className="mt-2 grid grid-cols-2">
                                            <div className="text-center text-sm font-semibold text-slate-700">{prevTimeDisplay}</div>
                                            <div className="text-center text-sm font-semibold text-slate-700">{currTimeDisplay}</div>
                                        </div>
                                    </div>

                                    {/* Radar */}
                                    <div className="mt-6">
                                        <div className="mb-2 text-sm font-semibold text-slate-700">総合レーダーチャート</div>
                                        <div className="h-[360px] w-full">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <RadarChart data={overallRadarData}>
                                                    <PolarGrid />
                                                    <PolarAngleAxis dataKey="name" />
                                                    <Legend />
                                                    <Radar name="全国平均" dataKey="全国平均" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.1} />
                                                    <Radar name="今回" dataKey="今回" stroke="#ef4444" fill="#ef4444" fillOpacity={0.1} />
                                                </RadarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                </Card>

                                {/* 下部：評価ランク基準 */}
                                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                                    <Card title="評価ランク基準">
                                        <table className="w-full text-sm">
                                            <tbody>
                                                <tr className="border-b">
                                                    <td className="w-28 p-2 text-slate-500">総合</td>
                                                    <td className="p-2">1320点満点</td>
                                                </tr>
                                                <tr className="border-b">
                                                    <td className="p-2 text-slate-500">AAA</td>
                                                    <td className="p-2">90%以上</td>
                                                </tr>
                                                <tr className="border-b">
                                                    <td className="p-2 text-slate-500">AA</td>
                                                    <td className="p-2">80%以上</td>
                                                </tr>
                                                <tr className="border-b">
                                                    <td className="p-2 text-slate-500">A</td>
                                                    <td className="p-2">70%以上</td>
                                                </tr>
                                                <tr>
                                                    <td className="p-2 text-slate-500">B以下</td>
                                                    <td className="p-2">60%未満</td>
                                                </tr>
                                            </tbody>
                                        </table>
                                    </Card>

                                    <Card title="評価ランク分布（参考）">
                                        <table className="w-full text-sm">
                                            <thead>
                                                <tr className="text-left text-slate-600">
                                                    <th className="p-2">ランク</th>
                                                    <th className="p-2">全国平均</th>
                                                    <th className="p-2">今回</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {JP_KEYS.map((k) => {
                                                    let a = 0, c = 0;

                                                    // 全国平均＝前回（CSVの score.previous または前回 assessment）
                                                    if (k === "総合") {
                                                        a = totalPrev;
                                                    } else if (k === "ケア") {
                                                        a = (prevCareTotal || prevCareTotalFromBlob);
                                                    } else if (k === "ワンカラー") {
                                                        a = (prevOneColorTotal || prevOneColorTotalFromBlob);
                                                    } else if (k === "タイム") {
                                                        a = (prevTimeTotal || prevTimeTotalFromBlob);
                                                    }

                                                    // 今回（assessment または score.current）
                                                    if (k === "総合") {
                                                        c = totalCur;
                                                    } else if (k === "ケア") {
                                                        c = (num(scoreCurrent?.["ケア スコア"]) ?? num(scoreCurrent?.["ケア"]) ?? num(assessment?.care_score)) ?? 0;
                                                    } else if (k === "ワンカラー") {
                                                        c = (num(scoreCurrent?.["ワンカラー スコア"]) ?? num(scoreCurrent?.["ワンカラー"]) ?? num(assessment?.one_color_score)) ?? 0;
                                                    } else if (k === "タイム") {
                                                        c = (num(scoreCurrent?.["タイム スコア"]) ?? num(scoreCurrent?.["タイム"]) ?? num(assessment?.time_score)) ?? 0;
                                                    }

                                                    const rA = rankFromScore(a, maxByAxis[k as AxisKey]);
                                                    const rC = rankFromScore(c, maxByAxis[k as AxisKey]);
                                                    return (
                                                        <tr key={k} className="border-t">
                                                            <td className="p-2">{k}</td>
                                                            <td className="p-2">{rA}</td>
                                                            <td className="p-2">{rC}</td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </Card>
                                </div>
                            </TabsContent>

                            {/* ケア詳細 */}
                            <TabsContent value="care" className="mt-3">
                                <div className="space-y-4">
                                    {/* Care Evaluation Graph */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ケア評価グラフ</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(careEvaluationGraph || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">今回</div>
                                                <div className="space-y-1">
                                                    {Object.entries(careScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* Care Comparison */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ケア比較</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(careComparison || {}).filter(([key]) => key.endsWith('平均')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">最終</div>
                                                <div className="space-y-1">
                                                    {Object.entries(careComparison || {}).filter(([key]) => key.endsWith('最終')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">ケアスコア</div>
                                                <div className="space-y-1">
                                                    {Object.entries(careScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* Care Radar Chart */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ケアレーダーチャート</div>
                                        <div className="h-[300px] w-full">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <RadarChart data={careRadarData}>
                                                    <PolarGrid />
                                                    <PolarAngleAxis dataKey="name" />
                                                    <Legend />
                                                    <Radar name="全国平均" dataKey="全国平均" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.1} />
                                                    <Radar name="今回" dataKey="今回" stroke="#ef4444" fill="#ef4444" fillOpacity={0.1} />
                                                </RadarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </Card>
                                </div>
                            </TabsContent>

                            {/* ワンカラー詳細 */}
                            <TabsContent value="onecolor" className="mt-3">
                                <div className="space-y-4">
                                    {/* One Color Evaluation Graph */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ワンカラー評価グラフ</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(oneColorEvaluationGraph || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">今回</div>
                                                <div className="space-y-1">
                                                    {Object.entries(oneColorScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* One Color Comparison */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ワンカラー比較</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(oneColorComparison || {}).filter(([key]) => key.endsWith('平均')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">最終</div>
                                                <div className="space-y-1">
                                                    {Object.entries(oneColorComparison || {}).filter(([key]) => key.endsWith('最終')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">ワンカラースコア</div>
                                                <div className="space-y-1">
                                                    {Object.entries(oneColorScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* One Color Radar Chart */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">ワンカラーレーダーチャート</div>
                                        <div className="h-[300px] w-full">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <RadarChart data={oneColorRadarData}>
                                                    <PolarGrid />
                                                    <PolarAngleAxis dataKey="name" />
                                                    <Legend />
                                                    <Radar name="全国平均" dataKey="全国平均" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.1} />
                                                    <Radar name="今回" dataKey="今回" stroke="#ef4444" fill="#ef4444" fillOpacity={0.1} />
                                                </RadarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </Card>
                                </div>
                            </TabsContent>

                            {/* タイム詳細 */}
                            <TabsContent value="time" className="mt-3">
                                <div className="space-y-4">
                                    {/* Time Evaluation Graph */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">タイム評価グラフ</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(timeEvaluationGraph || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">今回</div>
                                                <div className="space-y-1">
                                                    {Object.entries(timeScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* Time Comparison */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">タイム比較</div>
                                        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">平均</div>
                                                <div className="space-y-1">
                                                    {Object.entries(timeComparison || {}).filter(([key]) => key.endsWith('平均')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">最終</div>
                                                <div className="space-y-1">
                                                    {Object.entries(timeComparison || {}).filter(([key]) => key.endsWith('最終')).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                            <div>
                                                <div className="text-xs text-slate-500 mb-2">タイムスコア</div>
                                                <div className="space-y-1">
                                                    {Object.entries(timeScores || {}).map(([key, value]) => (
                                                        <div key={key} className="flex justify-between text-sm">
                                                            <span>{key}</span>
                                                            <span className="font-medium text-rose-600">{num(value)}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </div>
                                        </div>
                                    </Card>

                                    {/* Time Radar Chart */}
                                    <Card>
                                        <div className="mb-3 text-sm font-semibold text-slate-700">タイムレーダーチャート</div>
                                        <div className="h-[300px] w-full">
                                            <ResponsiveContainer width="100%" height="100%">
                                                <RadarChart data={timeRadarData}>
                                                    <PolarGrid />
                                                    <PolarAngleAxis dataKey="name" />
                                                    <Legend />
                                                    <Radar name="全国平均" dataKey="全国平均" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.1} />
                                                    <Radar name="今回" dataKey="今回" stroke="#ef4444" fill="#ef4444" fillOpacity={0.1} />
                                                </RadarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </Card>
                                </div>
                            </TabsContent>
                        </Tabs>
                    </div>

                    {/* Footer note */}
                    <div className="my-8 text-center text-[11px] text-slate-400">© Nail Skill Agency</div>
                </div>
            </main>
        </div>
    );
}
