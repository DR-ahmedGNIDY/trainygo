"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Pencil,
  Trash2,
  Scale,
  Dumbbell,
  Apple,
  Camera,
  Loader2,
  MessageSquare,
  KeyRound,
  Copy,
  Check,
  Plus,
  LayoutTemplate,
  MoreVertical,
  TrendingUp,
  TrendingDown,
  Trophy,
  Timer,
  RefreshCw,
  PauseCircle,
  PlayCircle,
  Snowflake,
  XCircle,
} from "lucide-react";
import { StatusBadge } from "@/components/dashboard/status-badge";
import { EmptyState } from "@/components/dashboard/empty-state";
import { LineTrend } from "@/components/dashboard/charts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/components/providers/i18n-provider";
import { GOAL_LABELS, label, EXERCISE_CHANGE_QUICK_REASON_LABELS, REQUEST_STATUS_LABELS } from "@/lib/i18n/labels";
import { updateClientAction, deleteClientAction, resetClientPasswordAction } from "@/lib/actions/clients";
import { resumeClientAction, cancelClientAction } from "@/lib/actions/subscription-freeze";
import { FreezeDialog, RenewDialog } from "@/components/coach/subscription-dialogs";
import { startConversationAction } from "@/lib/actions/messages";
import {
  createBlankProgramAction,
  createBlankNutritionPlanAction,
  saveProgramBuilderAction,
  savePlanBuilderAction,
  assignTemplateAction,
} from "@/lib/actions/programs";
import {
  listWorkoutTemplatesForPickerAction,
  type WorkoutTemplatePickerItem,
} from "@/lib/actions/templates";
import { WorkoutBuilder, type BWeek } from "@/components/builders/workout-builder";
import { NutritionBuilder } from "@/components/builders/nutrition-builder";
import type { ClientPerformanceAnalysis } from "@/lib/services/workout-analytics";
import type { AccountStatus, ClientGoal, Gender } from "@/lib/constants";
import type { IWorkoutWeek } from "@/models/WorkoutTemplate";
import type { IMeal } from "@/models/NutritionTemplate";
import type { mealsToBuilder } from "@/lib/builder-mappers";

export interface ProfileClient {
  id: string;
  name: string;
  username: string;
  code: string;
  email: string;
  phone: string;
  status: AccountStatus;
  goal?: ClientGoal;
  gender?: Gender;
  age?: number | null;
  height?: number | null;
  currentWeight?: number | null;
  startWeight?: number | null;
  freeze: {
    status: "active" | "frozen";
    remainingDays: number | null;
    totalFrozenDays: number;
    freezeStartDate: string | null;
    freezeReason: string | null;
    subscriptionStartDate: string | null;
    subscriptionEndDate: string | null;
  };
}

export interface FreezeHistoryRow {
  id: string;
  freezeDate: string;
  resumeDate: string | null;
  remainingDays: number;
  reason: string;
  notes: string;
}

export interface ClientProgramSummary {
  id: string;
  nameAr: string;
  nameEn: string;
  weeks: IWorkoutWeek[];
}

export interface ClientNutritionSummary {
  id: string;
  nameAr: string;
  nameEn: string;
  meals: ReturnType<typeof mealsToBuilder>;
}

export interface ExerciseChangeHistoryRow {
  id: string;
  status: "pending" | "approved" | "rejected";
  quickReason?: string;
  coachNote: string;
  createdAt: string;
  exerciseNameAr: string;
  exerciseNameEn: string;
  replacementNameAr: string;
  replacementNameEn: string;
}

type Measurement = {
  date: string;
  weight?: number;
  bodyFat?: number;
  chest?: number;
  waist?: number;
  arms?: number;
  thighs?: number;
};

export function ClientProfileView({
  client,
  weightSeries,
  history,
  canWrite,
  canAccessWorkout,
  canAccessNutrition,
  program,
  nutritionPlan,
  performanceAnalysis,
  exerciseChangeHistory,
  freezeHistory,
}: {
  client: ProfileClient;
  weightSeries: { label: string; value: number }[];
  history: Measurement[];
  canWrite: boolean;
  canAccessWorkout: boolean;
  canAccessNutrition: boolean;
  program: ClientProgramSummary | null;
  nutritionPlan: ClientNutritionSummary | null;
  performanceAnalysis: ClientPerformanceAnalysis;
  exerciseChangeHistory: ExerciseChangeHistoryRow[];
  freezeHistory: FreezeHistoryRow[];
}) {
  const { t, locale, dir } = useI18n();
  const L = (ar: string, en: string) => (locale === "ar" ? ar : en);
  const router = useRouter();
  const BackArrow = dir === "rtl" ? ArrowRight : ArrowLeft;
  const [editOpen, setEditOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [freezeOpen, setFreezeOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const isFrozen = client.freeze.status === "frozen";
  const subEndDate = client.freeze.subscriptionEndDate ? new Date(client.freeze.subscriptionEndDate) : null;
  const isExpired = !isFrozen && subEndDate != null && subEndDate.getTime() < Date.now();
  const [creatingProgram, startCreatingProgram] = useTransition();
  const [creatingPlan, startCreatingPlan] = useTransition();
  const [isPending, startTransition] = useTransition();
  const [programState, setProgramState] = useState(program);
  const [nutritionState, setNutritionState] = useState(nutritionPlan);
  // "Start from template" picker for a client with no program yet.
  const [tplPickerOpen, setTplPickerOpen] = useState(false);
  const [templates, setTemplates] = useState<WorkoutTemplatePickerItem[]>([]);
  const [tplLoading, setTplLoading] = useState(false);
  const [assigningId, setAssigningId] = useState<string | null>(null);

  const latest = history[history.length - 1];
  const first = history[0];
  const lostKg =
    client.startWeight && client.currentWeight
      ? client.startWeight - client.currentWeight
      : 0;

  const measureFields: { key: keyof Measurement; label: string; unit: string }[] = [
    { key: "weight", label: t.client.currentWeight, unit: "kg" },
    { key: "chest", label: L("الصدر", "Chest"), unit: "cm" },
    { key: "waist", label: L("الخصر", "Waist"), unit: "cm" },
    { key: "arms", label: L("الذراع", "Arms"), unit: "cm" },
    { key: "thighs", label: L("الفخذ", "Thighs"), unit: "cm" },
    { key: "bodyFat", label: L("نسبة الدهون", "Body fat"), unit: "%" },
  ];

  function onDelete() {
    if (!window.confirm(`${t.common.delete}: ${client.name}?`)) return;
    startTransition(async () => {
      await deleteClientAction(client.id);
      router.push("/coach/clients");
    });
  }

  function onResume() {
    if (!window.confirm(L("استئناف اشتراك هذا العميل؟", "Resume this client's subscription?"))) return;
    startTransition(async () => {
      const res = await resumeClientAction(client.id);
      if (res.ok) router.refresh();
      else window.alert(res.error);
    });
  }

  function onCancel() {
    if (!window.confirm(L("إيقاف اشتراك هذا العميل نهائياً؟ سيفقد الوصول فوراً.", "End this client's subscription now? They will lose access immediately."))) return;
    startTransition(async () => {
      const res = await cancelClientAction(client.id);
      if (res.ok) router.refresh();
      else window.alert(res.error);
    });
  }

  function createProgram() {
    const nameAr = L(`برنامج ${client.name}`, `${client.name}'s program`);
    const nameEn = `${client.name}'s program`;
    startCreatingProgram(async () => {
      const res = await createBlankProgramAction(client.id, { nameAr, nameEn });
      if (res.ok) {
        setProgramState({
          id: res.data!.id,
          nameAr,
          nameEn,
          weeks: [{ weekNumber: 1, name: { ar: "الأسبوع 1", en: "Week 1" }, days: [] }] as unknown as IWorkoutWeek[],
        });
      }
    });
  }

  function openTemplatePicker() {
    setTplPickerOpen(true);
    setTplLoading(true);
    listWorkoutTemplatesForPickerAction().then((res) => {
      if (res.ok) setTemplates(res.data!);
      setTplLoading(false);
    });
  }

  function startFromTemplate(tpl: WorkoutTemplatePickerItem) {
    setAssigningId(tpl.id);
    startCreatingProgram(async () => {
      const res = await assignTemplateAction(tpl.id, client.id);
      setAssigningId(null);
      if (res.ok) {
        setProgramState({
          id: res.data!.id,
          nameAr: tpl.nameAr,
          nameEn: tpl.nameEn,
          weeks: tpl.weeks as unknown as IWorkoutWeek[],
        });
        setTplPickerOpen(false);
      } else {
        window.alert(res.error);
      }
    });
  }

  function createNutritionPlan() {
    const nameAr = L(`نظام غذائي ${client.name}`, `${client.name}'s nutrition plan`);
    const nameEn = `${client.name}'s nutrition plan`;
    startCreatingPlan(async () => {
      const res = await createBlankNutritionPlanAction(client.id, { nameAr, nameEn });
      if (res.ok) {
        setNutritionState({ id: res.data!.id, nameAr, nameEn, meals: [] });
      }
    });
  }

  async function saveProgram(data: { nameAr: string; nameEn: string; weeks: BWeek[] }) {
    if (!programState) return { ok: false as const, error: "NOT_FOUND", code: "NOT_FOUND" };
    const res = await saveProgramBuilderAction(programState.id, {
      nameAr: data.nameAr,
      nameEn: data.nameEn,
      weeks: data.weeks as unknown as IWorkoutWeek[],
    });
    if (res.ok) setProgramState((p) => (p ? { ...p, nameAr: data.nameAr, nameEn: data.nameEn, weeks: data.weeks as unknown as IWorkoutWeek[] } : p));
    return res;
  }

  async function saveNutritionPlan(data: { nameAr: string; nameEn: string; meals: unknown[] }) {
    if (!nutritionState) return { ok: false as const, error: "NOT_FOUND", code: "NOT_FOUND" };
    const res = await savePlanBuilderAction(nutritionState.id, data.meals as IMeal[]);
    if (res.ok) setNutritionState((p) => (p ? { ...p, meals: data.meals as ReturnType<typeof mealsToBuilder> } : p));
    return res;
  }

  return (
    <div>
      <Button asChild variant="ghost" size="sm" className="mb-3 -ms-2">
        <Link href="/coach/clients">
          <BackArrow className="h-4 w-4" />
          {t.dashboard.coachNav.allClients}
        </Link>
      </Button>

      <Card className="mb-6">
        <CardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Avatar className="h-16 w-16">
              <AvatarFallback className="bg-primary/10 text-lg text-primary">
                {client.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}
              </AvatarFallback>
            </Avatar>
            <div>
              <h2 className="text-xl font-bold">{client.name}</h2>
              <p className="text-sm text-muted-foreground" dir="ltr">
                {client.code} · @{client.username}
              </p>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {client.goal && <Badge variant="secondary">{label(GOAL_LABELS, client.goal, locale)}</Badge>}
                <StatusBadge status={client.status} />
                {isFrozen && (
                  <Badge variant="warning" className="gap-1">
                    <Snowflake className="h-3 w-3" />
                    {L("مجمّد", "Frozen")}
                  </Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={isPending}
              onClick={() =>
                startTransition(async () => {
                  const res = await startConversationAction(client.id);
                  if (res.ok) router.push(`/coach/messages?c=${res.data!.id}`);
                })
              }
            >
              <MessageSquare className="h-4 w-4" />
              {t.dashboard.coachNav.messages}
            </Button>
            {canWrite && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" disabled={isPending}>
                    {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreVertical className="h-4 w-4" />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => setEditOpen(true)}>
                    <Pencil className="h-4 w-4" />
                    {L("تعديل العميل", "Edit client")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setResetOpen(true)}>
                    <KeyRound className="h-4 w-4" />
                    {L("إعادة تعيين كلمة المرور", "Reset password")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={onDelete} className="text-destructive focus:text-destructive">
                    <Trash2 className="h-4 w-4" />
                    {L("حذف العميل", "Delete client")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="overview">
        <TabsList className="flex w-full justify-start gap-1 overflow-x-auto scrollbar-thin sm:w-auto sm:flex-wrap sm:overflow-visible">
          <TabsTrigger value="overview" className="shrink-0">{t.dashboard.overview}</TabsTrigger>
          {canAccessWorkout && (
            <TabsTrigger value="program" className="shrink-0">{L("برنامج التمرين", "Workout program")}</TabsTrigger>
          )}
          {canAccessNutrition && (
            <TabsTrigger value="nutrition" className="shrink-0">{t.dashboard.coachNav.nutrition}</TabsTrigger>
          )}
          <TabsTrigger value="progress" className="shrink-0">{t.dashboard.coachNav.progress}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <Card className="mb-4">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-base">
                <Snowflake className="h-4 w-4 text-primary" />
                {L("الاشتراك", "Subscription")}
              </CardTitle>
              {canWrite && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" disabled={isPending} onClick={() => setRenewOpen(true)}>
                    <RefreshCw className="h-4 w-4" />
                    {L("تجديد الاشتراك", "Renew subscription")}
                  </Button>
                  {isFrozen ? (
                    <Button variant="default" size="sm" className="bg-success text-success-foreground hover:bg-success/90" disabled={isPending} onClick={onResume}>
                      <PlayCircle className="h-4 w-4" />
                      {L("استئناف الاشتراك", "Resume subscription")}
                    </Button>
                  ) : (
                    !isExpired && (
                      <Button variant="outline" size="sm" disabled={isPending} onClick={() => setFreezeOpen(true)}>
                        <PauseCircle className="h-4 w-4" />
                        {L("تجميد الاشتراك", "Freeze subscription")}
                      </Button>
                    )
                  )}
                  {!isExpired && (
                    <Button variant="outline" size="sm" className="border-destructive text-destructive hover:bg-destructive/10" disabled={isPending} onClick={onCancel}>
                      <XCircle className="h-4 w-4" />
                      {L("إيقاف الاشتراك", "End subscription")}
                    </Button>
                  )}
                </div>
              )}
            </CardHeader>
            <CardContent>
              {isFrozen ? (
                <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
                  <p className="font-medium">{L("الاشتراك مجمّد مؤقتاً", "Subscription is temporarily frozen")}</p>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>{L("الأيام المتبقية المحفوظة:", "Preserved remaining days:")} <b className="text-foreground">{client.freeze.remainingDays ?? "—"}</b></span>
                    {client.freeze.freezeStartDate && (
                      <span dir="ltr">{L("مُجمّد منذ", "Frozen since")} {new Date(client.freeze.freezeStartDate).toLocaleDateString("en-GB")}</span>
                    )}
                    {client.freeze.freezeReason && <span>· {client.freeze.freezeReason}</span>}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">{L("ينتهي في", "Ends on")}</p>
                    <p className="font-medium" dir="ltr">{client.freeze.subscriptionEndDate ? new Date(client.freeze.subscriptionEndDate).toLocaleDateString("en-GB") : "—"}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">{L("إجمالي أيام التجميد", "Total frozen days")}</p>
                    <p className="font-medium">{client.freeze.totalFrozenDays}</p>
                  </div>
                </div>
              )}

              {freezeHistory.length > 0 && (
                <div className="mt-4">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{L("سجل التجميد", "Freeze timeline")}</p>
                  <div className="space-y-2">
                    {freezeHistory.map((h) => (
                      <div key={h.id} className="flex items-start gap-2 rounded-lg border p-2.5 text-xs">
                        <Snowflake className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                        <div className="flex-1">
                          <p dir="ltr" className="text-foreground">
                            {new Date(h.freezeDate).toLocaleDateString("en-GB")}
                            {" → "}
                            {h.resumeDate ? new Date(h.resumeDate).toLocaleDateString("en-GB") : L("مستمر", "ongoing")}
                          </p>
                          <p className="text-muted-foreground">
                            {L("الأيام المتبقية:", "Remaining days:")} {h.remainingDays}
                            {h.reason && ` · ${h.reason}`}
                          </p>
                          {h.notes && <p className="mt-0.5 text-muted-foreground">{h.notes}</p>}
                        </div>
                        <Badge variant={h.resumeDate ? "success" : "warning"} className="shrink-0">
                          {h.resumeDate ? L("استؤنف", "Resumed") : L("مجمّد", "Frozen")}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Card><CardContent className="p-5"><p className="text-sm text-muted-foreground">{t.client.currentWeight}</p><p className="text-2xl font-bold">{client.currentWeight ?? "—"}{client.currentWeight ? " kg" : ""}</p></CardContent></Card>
            <Card><CardContent className="p-5"><p className="text-sm text-muted-foreground">{L("نقطة البداية", "Starting")}</p><p className="text-2xl font-bold">{client.startWeight ?? "—"}{client.startWeight ? " kg" : ""}</p></CardContent></Card>
            <Card><CardContent className="p-5"><p className="text-sm text-muted-foreground">{L("التغير", "Change")}</p><p className="text-2xl font-bold text-success">{lostKg > 0 ? `-${lostKg}` : lostKg}{lostKg ? " kg" : ""}</p></CardContent></Card>
            <Card><CardContent className="p-5"><p className="text-sm text-muted-foreground">{L("الطول", "Height")}</p><p className="text-2xl font-bold">{client.height ?? "—"}{client.height ? " cm" : ""}</p></CardContent></Card>
          </div>
          <Card className="mt-4">
            <CardHeader><CardTitle className="text-base">{t.client.weightTrend}</CardTitle></CardHeader>
            <CardContent>
              {weightSeries.length > 0 ? (
                <LineTrend data={weightSeries} xKey="label" yKey="value" />
              ) : (
                <EmptyState icon={Scale} title={L("لا توجد قياسات بعد", "No measurements yet")} />
              )}
            </CardContent>
          </Card>

          {canAccessWorkout && (
          <Card className="mt-4">
            <CardHeader><CardTitle className="text-base">{L(`تحليل الأداء — آخر ${performanceAnalysis.periodDays} يوماً`, `Performance analysis — last ${performanceAnalysis.periodDays} days`)}</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border p-3 text-center">
                {performanceAnalysis.strengthChangePercent != null && performanceAnalysis.strengthChangePercent < 0 ? (
                  <TrendingDown className="mx-auto mb-1 h-4 w-4 text-destructive" />
                ) : (
                  <TrendingUp className="mx-auto mb-1 h-4 w-4 text-success" />
                )}
                <p className="text-lg font-bold">
                  {performanceAnalysis.strengthChangePercent != null ? `${performanceAnalysis.strengthChangePercent > 0 ? "+" : ""}${performanceAnalysis.strengthChangePercent}%` : "—"}
                </p>
                <p className="text-xs text-muted-foreground">{L("زيادة قوة", "Strength change")}</p>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <TrendingUp className="mx-auto mb-1 h-4 w-4 text-success" />
                <p className="text-lg font-bold">{performanceAnalysis.topGain ? `+${performanceAnalysis.topGain.deltaKg}kg` : "—"}</p>
                <p className="truncate text-xs text-muted-foreground">{performanceAnalysis.topGain ? (locale === "ar" ? performanceAnalysis.topGain.nameAr : performanceAnalysis.topGain.nameEn) : L("لا يوجد", "None")}</p>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <TrendingDown className="mx-auto mb-1 h-4 w-4 text-destructive" />
                <p className="text-lg font-bold">{performanceAnalysis.topLoss ? `${performanceAnalysis.topLoss.deltaKg}kg` : "—"}</p>
                <p className="truncate text-xs text-muted-foreground">{performanceAnalysis.topLoss ? (locale === "ar" ? performanceAnalysis.topLoss.nameAr : performanceAnalysis.topLoss.nameEn) : L("لا يوجد", "None")}</p>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <Trophy className="mx-auto mb-1 h-4 w-4 text-amber-500" />
                <p className="text-lg font-bold">{performanceAnalysis.prCount}</p>
                <p className="text-xs text-muted-foreground">{L("رقم قياسي", "PRs")}</p>
              </div>
              <div className="rounded-lg border p-3 text-center sm:col-span-4">
                <Timer className="mx-auto mb-1 h-4 w-4 text-primary" />
                <p className="text-lg font-bold">{performanceAnalysis.avgSessionDurationSeconds != null ? `${Math.round(performanceAnalysis.avgSessionDurationSeconds / 60)} ${L("دقيقة", "min")}` : "—"}</p>
                <p className="text-xs text-muted-foreground">{L("متوسط مدة الجلسة", "Avg. session duration")}</p>
              </div>
            </CardContent>
          </Card>
          )}

          {canAccessWorkout && (
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <RefreshCw className="h-4 w-4" />
                {L("سجل تغييرات التمارين", "Exercise change history")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {exerciseChangeHistory.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  {L("لا توجد طلبات تغيير تمارين بعد.", "No exercise change requests yet.")}
                </p>
              ) : (
                <div className="space-y-2">
                  {exerciseChangeHistory.map((h) => {
                    const variant = h.status === "approved" ? "success" : h.status === "rejected" ? "destructive" : "warning";
                    return (
                      <div key={h.id} className="rounded-lg border p-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-medium">
                            {locale === "ar" ? h.exerciseNameAr : h.exerciseNameEn}
                            {h.status === "approved" && (h.replacementNameAr || h.replacementNameEn) && (
                              <span className="text-muted-foreground"> → {locale === "ar" ? h.replacementNameAr : h.replacementNameEn}</span>
                            )}
                          </p>
                          <Badge variant={variant}>{label(REQUEST_STATUS_LABELS, h.status, locale)}</Badge>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span dir="ltr">{new Date(h.createdAt).toLocaleDateString("en-GB")}</span>
                          {h.quickReason && <span>· {label(EXERCISE_CHANGE_QUICK_REASON_LABELS, h.quickReason, locale)}</span>}
                        </div>
                        {h.coachNote && (
                          <p className="mt-1.5 text-xs text-foreground">
                            <span className="text-muted-foreground">{L("ملاحظة المدرب: ", "Coach's note: ")}</span>
                            {h.coachNote}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          )}
        </TabsContent>

        {canAccessWorkout && (
        <TabsContent value="program">
          {programState ? (
            <div>
              <p className="mb-3 text-xs text-muted-foreground">{L("نسخة مستقلة لهذا العميل — تعديلها لا يؤثر على أي قالب.", "An independent copy for this client — editing it never affects any template.")}</p>
              <WorkoutBuilder
                flat
                initialNameAr={programState.nameAr}
                initialNameEn={programState.nameEn}
                initialWeeks={programState.weeks as unknown as BWeek[]}
                onSave={saveProgram}
              />
            </div>
          ) : (
            <EmptyState
              icon={Dumbbell}
              title={L("لا يوجد برنامج تمرين", "No workout program yet")}
              description={L("أنشئ برنامج تمرين خاصاً بهذا العميل.", "Create a workout program for this client.")}
            >
              {canWrite && (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button onClick={openTemplatePicker} disabled={creatingProgram} className="gap-1.5">
                    <LayoutTemplate className="h-4 w-4" />{L("ابدأ من قالب", "Start from template")}
                  </Button>
                  <Button variant="outline" onClick={createProgram} disabled={creatingProgram} className="gap-1.5">
                    {creatingProgram && !assigningId ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                    {L("ابدأ من جديد", "Start from scratch")}
                  </Button>
                </div>
              )}
            </EmptyState>
          )}
        </TabsContent>
        )}

        {canAccessNutrition && (
        <TabsContent value="nutrition">
          {nutritionState ? (
            <div>
              <p className="mb-3 text-xs text-muted-foreground">{L("نسخة مستقلة لهذا العميل — تعديلها لا يؤثر على أي قالب.", "An independent copy for this client — editing it never affects any template.")}</p>
              <NutritionBuilder
                initialNameAr={nutritionState.nameAr}
                initialNameEn={nutritionState.nameEn}
                initialMeals={nutritionState.meals}
                onSave={saveNutritionPlan}
              />
            </div>
          ) : (
            <EmptyState
              icon={Apple}
              title={L("لا يوجد نظام غذائي", "No nutrition plan yet")}
              description={L("أنشئ نظاماً غذائياً خاصاً بهذا العميل.", "Create a nutrition plan for this client.")}
            >
              {canWrite && (
                <Button onClick={createNutritionPlan} disabled={creatingPlan}>
                  {creatingPlan && <Loader2 className="h-4 w-4 animate-spin" />}
                  {L("إنشاء نظام غذائي", "Create nutrition plan")}
                </Button>
              )}
            </EmptyState>
          )}
        </TabsContent>
        )}

        <TabsContent value="progress">
          {history.length === 0 ? (
            <EmptyState icon={Camera} title={L("لا توجد قياسات بعد", "No measurements yet")} description={L("ستظهر القياسات هنا عندما يسجلها العميل.", "Measurements appear here once the client logs them.")} />
          ) : (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {measureFields.map((f) => {
                const cur = latest?.[f.key] as number | undefined;
                const start = first?.[f.key] as number | undefined;
                const change = cur != null && start != null ? +(cur - start).toFixed(1) : null;
                if (cur == null) return null;
                return (
                  <Card key={f.key}>
                    <CardContent className="flex items-center justify-between p-5">
                      <div>
                        <p className="text-sm text-muted-foreground">{f.label}</p>
                        <p className="text-xl font-bold">{cur}<span className="text-sm font-normal text-muted-foreground"> {f.unit}</span></p>
                      </div>
                      {change != null && (
                        <Badge variant={change <= 0 ? "success" : "secondary"}>{change > 0 ? "+" : ""}{change}</Badge>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {canWrite && (
        <>
          <EditClientDialog
            open={editOpen}
            onOpenChange={setEditOpen}
            client={client}
            onSaved={() => { setEditOpen(false); router.refresh(); }}
          />
          <ResetPasswordDialog
            open={resetOpen}
            onOpenChange={setResetOpen}
            clientId={client.id}
          />
          <FreezeDialog
            open={freezeOpen}
            onOpenChange={setFreezeOpen}
            clientId={client.id}
            onDone={() => { setFreezeOpen(false); router.refresh(); }}
          />
          <RenewDialog
            open={renewOpen}
            onOpenChange={setRenewOpen}
            clientId={client.id}
            expired={isExpired}
            onDone={() => { setRenewOpen(false); router.refresh(); }}
          />
          <Dialog open={tplPickerOpen} onOpenChange={setTplPickerOpen}>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>{L("ابدأ من قالب", "Start from a template")}</DialogTitle>
              </DialogHeader>
              <div className="max-h-96 space-y-2 overflow-y-auto scrollbar-thin">
                {tplLoading ? (
                  <p className="py-8 text-center text-sm text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></p>
                ) : templates.length === 0 ? (
                  <div className="py-8 text-center">
                    <p className="text-sm text-muted-foreground">{L("لا توجد قوالب تمرين بعد.", "You have no workout templates yet.")}</p>
                    <Button asChild variant="link" className="mt-1">
                      <Link href="/coach/templates">{L("أنشئ قالباً أولاً", "Create a template first")}</Link>
                    </Button>
                  </div>
                ) : (
                  templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={!!assigningId}
                      onClick={() => startFromTemplate(tpl)}
                      className="flex w-full items-center justify-between gap-3 rounded-lg border p-3 text-start transition-colors hover:bg-accent disabled:opacity-60"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{locale === "ar" ? tpl.nameAr : tpl.nameEn}</p>
                        <p className="text-xs text-muted-foreground">
                          {tpl.dayCount} {L("يوم", "days")} · {tpl.exerciseCount} {L("تمرين", "exercises")}
                        </p>
                      </div>
                      {assigningId === tpl.id ? (
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
                      ) : (
                        <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                  ))
                )}
              </div>
            </DialogContent>
          </Dialog>
        </>
      )}
    </div>
  );
}

function ResetPasswordDialog({
  open,
  onOpenChange,
  clientId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  clientId: string;
}) {
  const { t, locale } = useI18n();
  const L = (ar: string, en: string) => (locale === "ar" ? ar : en);
  const [saving, setSaving] = useState(false);
  const [password, setPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  function close(v: boolean) {
    onOpenChange(v);
    if (!v) {
      setPassword(null);
      setCopied(false);
    }
  }

  async function generate() {
    setSaving(true);
    const res = await resetClientPasswordAction(clientId);
    setSaving(false);
    if (res.ok) setPassword(res.data!.password);
  }

  function copy() {
    if (!password) return;
    navigator.clipboard.writeText(password);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{L("إعادة تعيين كلمة المرور", "Reset password")}</DialogTitle>
        </DialogHeader>
        {!password ? (
          <p className="text-sm text-muted-foreground">
            {L(
              "سيتم إنشاء كلمة مرور جديدة وآمنة لهذا العميل. سيُطلب منه تعيين كلمة مرور خاصة به عند أول تسجيل دخول.",
              "A new secure password will be generated for this client. They'll be required to set their own on first login.",
            )}
          </p>
        ) : (
          <div className="space-y-2">
            <Label>{L("كلمة المرور الجديدة", "New password")}</Label>
            <div className="flex gap-2">
              <Input dir="ltr" readOnly value={password} className="font-mono" />
              <Button type="button" variant="outline" size="icon" onClick={copy}>
                {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {L("شارك هذه الكلمة مع العميل بالطريقة التي تراها مناسبة. لن تظهر مرة أخرى.", "Share this with the client however you prefer. It won't be shown again.")}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>{password ? t.common.close : t.common.cancel}</Button>
          {!password && (
            <Button onClick={generate} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {L("إنشاء كلمة مرور جديدة", "Generate new password")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditClientDialog({
  open,
  onOpenChange,
  client,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  client: ProfileClient;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const L = (ar: string, en: string) => (locale === "ar" ? ar : en);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: client.name,
    phone: client.phone,
    email: client.email,
    age: client.age?.toString() ?? "",
    gender: client.gender ?? "",
    height: client.height?.toString() ?? "",
    weight: client.currentWeight?.toString() ?? "",
    goal: client.goal ?? "",
  });
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setSaving(true);
    await updateClientAction(client.id, {
      name: form.name,
      phone: form.phone,
      email: form.email || undefined,
      age: form.age || undefined,
      gender: (form.gender as Gender) || undefined,
      height: form.height || undefined,
      weight: form.weight || undefined,
      goal: (form.goal as ClientGoal) || undefined,
    });
    setSaving(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.common.edit} — {client.name}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2"><Label>{t.common.name}</Label><Input value={form.name} onChange={(e) => set("name")(e.target.value)} /></div>
          <div className="space-y-2"><Label>{t.common.phone}</Label><Input dir="ltr" value={form.phone} onChange={(e) => set("phone")(e.target.value)} /></div>
          <div className="space-y-2"><Label>{t.common.email}</Label><Input dir="ltr" value={form.email} onChange={(e) => set("email")(e.target.value)} /></div>
          <div className="space-y-2"><Label>{L("العمر", "Age")}</Label><Input type="number" value={form.age} onChange={(e) => set("age")(e.target.value)} /></div>
          <div className="space-y-2">
            <Label>{L("الجنس", "Gender")}</Label>
            <Select value={form.gender} onValueChange={set("gender")}>
              <SelectTrigger><SelectValue placeholder={L("اختر", "Select")} /></SelectTrigger>
              <SelectContent><SelectItem value="male">{L("ذكر", "Male")}</SelectItem><SelectItem value="female">{L("أنثى", "Female")}</SelectItem></SelectContent>
            </Select>
          </div>
          <div className="space-y-2"><Label>{L("الطول (سم)", "Height (cm)")}</Label><Input type="number" value={form.height} onChange={(e) => set("height")(e.target.value)} /></div>
          <div className="space-y-2"><Label>{L("الوزن (كجم)", "Weight (kg)")}</Label><Input type="number" value={form.weight} onChange={(e) => set("weight")(e.target.value)} /></div>
          <div className="space-y-2 sm:col-span-2">
            <Label>{L("الهدف", "Goal")}</Label>
            <Select value={form.goal} onValueChange={set("goal")}>
              <SelectTrigger><SelectValue placeholder={L("اختر الهدف", "Select goal")} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="muscle_building">{L("زيادة كتلة عضلية", "Muscle Building")}</SelectItem>
                <SelectItem value="fat_loss">{L("نزول في الوزن", "Fat Loss")}</SelectItem>
                <SelectItem value="athletic_conditioning">{L("إعداد بدني", "Athletic Conditioning")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t.common.cancel}</Button>
          <Button onClick={save} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />}{t.common.save}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
