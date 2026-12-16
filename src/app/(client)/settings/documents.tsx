import { useState, useEffect, useCallback, useRef } from "react";
import { FileSignature, LayoutTemplate } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { useAuth, useClientProfile } from "../../../hooks/useAuth";
import { useClientFeatures } from "../../../hooks/useClientFeatures";
import { AppShell } from "../../../components/layout/AppShell";
import { SectionCard } from "../../../components/ui/SectionCard";
import { SaveBar } from "../../../components/ui/SaveBar";
import { SettingsPageSkeleton } from "./_components/SettingsSkeleton";
import { useToast } from "../../../hooks/useToast";
import {
  LOGO_DEFAULT_SIZE,
  CLASSIC_V2_SECTION_FONT_KEYS,
  CLASSIC_V2_SECTION_INHERIT,
  CLASSIC_V2_DEFAULT_SECTION_SCALES,
} from "../../../constants";
import type { ClassicV2SectionFontKey } from "../../../constants";
import { SettingsTabs } from "./_components/SettingsTabs";
import {
  CLASSIC_V2_DEFAULT_OPTIONS,
  DOC_VISIBILITY_TYPES,
  type ClassicV2Options,
} from "./_components/documents/constants";
import { DocumentsSectionNav } from "./_components/documents/DocumentsSectionNav";
import { HeaderSettingsSection } from "./_components/documents/HeaderSettingsSection";
import { TemplateSettings } from "./_components/documents/TemplateSettings";
import { FontScaleSettings } from "./_components/documents/FontScaleSettings";
import { TermsSettings } from "./_components/documents/TermsSettings";
import { SignatureStampSettings } from "./_components/documents/SignatureStampSettings";
import { DefaultsSettings } from "./_components/documents/DefaultsSettings";
import type { ClientProfile } from "../../../types";

export default function SettingsDocumentsPage() {
  const { profile } = useAuth();
  const { clientProfile, loading, setClientProfile } = useClientProfile(profile?.id);
  const { hasFeature } = useClientFeatures(profile?.id);
  const toast = useToast();

  const hasClassicV2 = hasFeature("classic_v2_template");
  const [logoKey, setLogoKey] = useState<string | null>(null);
  const [logoSize, setLogoSize] = useState(LOGO_DEFAULT_SIZE);
  const [showLogo, setShowLogo] = useState(true);
  const [showCompanyName, setShowCompanyName] = useState(true);
  const [logoLayout, setLogoLayout] = useState<"left" | "above">("left");
  const [pdfTemplate, setPdfTemplate] = useState<"modern" | "classic_v2">("modern");
  const [classicV2FontScale, setClassicV2FontScale] = useState("normal");
  const [classicV2FullPageHeader, setClassicV2FullPageHeader] = useState(false);
  const [classicV2HideEnglishLabels, setClassicV2HideEnglishLabels] = useState(false);
  const [classicV2CompactSignature, setClassicV2CompactSignature] = useState(false);
  const [classicV2TableLines, setClassicV2TableLines] = useState<"all" | "rows" | "none">("all");
  const [classicV2SignEveryPage, setClassicV2SignEveryPage] = useState(false);
  const [classicV2RegularItemFont, setClassicV2RegularItemFont] = useState(false);
  const [classicV2CompactDn, setClassicV2CompactDn] = useState(false);
  const [classicV2ColumnRules, setClassicV2ColumnRules] = useState(false);
  const [classicV2SectionScales, setClassicV2SectionScales] = useState<
    Record<ClassicV2SectionFontKey, string>
  >(CLASSIC_V2_DEFAULT_SECTION_SCALES);
  const [classicV2TypeScales, setClassicV2TypeScales] = useState<
    Record<string, Record<string, string>>
  >({});
  const [scaleTab, setScaleTab] = useState<string>("default");
  const [termsTab, setTermsTab] = useState<string>("invoice");
  const [termsByType, setTermsByType] = useState<Record<string, string>>({});
  const [signatureKey, setSignatureKey] = useState<string | null>(null);
  const [stampKey, setStampKey] = useState<string | null>(null);
  const [signatureScale, setSignatureScale] = useState("medium");
  const [stampScale, setStampScale] = useState("medium");
  const [showSignatureOnWht, setShowSignatureOnWht] = useState(true);
  const [showStampOnWht, setShowStampOnWht] = useState(true);
  const [showSignatureMaster, setShowSignatureMaster] = useState(true);
  const [showStampMaster, setShowStampMaster] = useState(true);
  const [showSignatureOnDocs, setShowSignatureOnDocs] = useState<Record<string, boolean>>({});
  const [showStampOnDocs, setShowStampOnDocs] = useState<Record<string, boolean>>({});
  const [dnShowFullTotals, setDnShowFullTotals] = useState(false);
  const [dnAmountDisplay, setDnAmountDisplay] = useState<"full" | "hidden" | "blank" | null>(
    "hidden",
  );
  const [requireDnPriceReview, setRequireDnPriceReview] = useState(false);
  // Discount inputs in document forms (display-only; off = hidden).
  const [discountsEnabled, setDiscountsEnabled] = useState(true);
  const [priceWarnPct, setPriceWarnPct] = useState("10");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const hydratedWorkspaceRef = useRef<string | null>(null);
  const workspaceId = profile?.workspace_user_id ?? profile?.id ?? null;

  const hydrateFromProfile = useCallback(
    (source?: ClientProfile | null) => {
      const p = source ?? clientProfile;
      if (!p) return;
      setLogoKey(p.logo_url);
      setLogoSize(p.logo_size || LOGO_DEFAULT_SIZE);
      setShowLogo(p.show_logo !== false);
      setShowCompanyName(p.show_company_name !== false);
      setLogoLayout(p.logo_layout === "above" ? "above" : "left");
      setPdfTemplate(
        (["modern", "classic_v2"] as const).includes(p.pdf_template) ? p.pdf_template : "modern",
      );
      // Shared pdf_* columns are canonical; classic_v2_* is the pre-migration
      // fallback so the page still hydrates before the migration is applied.
      setClassicV2FontScale(p.pdf_font_scale ?? p.classic_v2_font_scale ?? "normal");
      setClassicV2SectionScales({
        ...CLASSIC_V2_DEFAULT_SECTION_SCALES,
        ...(p.pdf_section_font_scales ?? p.classic_v2_section_font_scales ?? {}),
      });
      setClassicV2TypeScales(p.pdf_type_font_scales ?? p.classic_v2_type_font_scales ?? {});
      setTermsByType({ ...(p.classic_terms_by_type || {}) });
      setClassicV2FullPageHeader(p.classic_v2_full_page_header === true);
      setClassicV2HideEnglishLabels(p.classic_v2_hide_english_labels === true);
      setClassicV2CompactSignature(p.classic_v2_compact_signature === true);
      setClassicV2TableLines(
        p.classic_v2_table_lines === "rows" || p.classic_v2_table_lines === "none"
          ? p.classic_v2_table_lines
          : "all",
      );
      setClassicV2SignEveryPage(p.classic_v2_sign_every_page === true);
      setClassicV2RegularItemFont(p.classic_v2_regular_item_font === true);
      setClassicV2CompactDn(p.classic_v2_compact_dn === true);
      setClassicV2ColumnRules(p.classic_v2_column_rules_continuous === true);
      setSignatureKey(p.signature_url || null);
      setStampKey(p.stamp_url || null);
      setSignatureScale(p.signature_scale || "medium");
      setStampScale(p.stamp_scale || "medium");
      setShowSignatureOnWht(p.show_signature_on_wht !== false);
      setShowStampOnWht(p.show_stamp_on_wht !== false);
      setShowSignatureOnDocs(
        DOC_VISIBILITY_TYPES.reduce(
          (acc, t) => {
            if (t.key === "wht") {
              acc[t.key] = p.show_signature_on_wht !== false;
            } else {
              const map = p.show_signature_on_docs as Record<string, boolean> | null;
              acc[t.key] = map ? map[t.key] !== false : true;
            }
            return acc;
          },
          {} as Record<string, boolean>,
        ),
      );
      const sigMap = p.show_signature_on_docs as Record<string, boolean> | null;
      setShowSignatureMaster(!sigMap || !Object.values(sigMap).every((v) => v === false));
      const stpMap = p.show_stamp_on_docs as Record<string, boolean> | null;
      setShowStampMaster(!stpMap || !Object.values(stpMap).every((v) => v === false));
      setShowStampOnDocs(
        DOC_VISIBILITY_TYPES.reduce(
          (acc, t) => {
            if (t.key === "wht") {
              acc[t.key] = p.show_stamp_on_wht !== false;
            } else {
              const map = p.show_stamp_on_docs as Record<string, boolean> | null;
              acc[t.key] = map ? map[t.key] !== false : true;
            }
            return acc;
          },
          {} as Record<string, boolean>,
        ),
      );
      setDnShowFullTotals(p.delivery_note_show_full_totals === true);
      setDnAmountDisplay(p.delivery_note_amount_display ?? null);
      setRequireDnPriceReview(p.require_dn_price_review === true);
      setDiscountsEnabled(p.discounts_enabled !== false);
      setPriceWarnPct(
        p.price_deviation_warn_pct != null ? String(p.price_deviation_warn_pct) : "10",
      );
    },
    [clientProfile],
  );

  useEffect(() => {
    if (!clientProfile) {
      hydratedWorkspaceRef.current = null;
      return;
    }
    const workspaceKey = workspaceId ?? "current";
    if (hydratedWorkspaceRef.current === workspaceKey) return;
    hydratedWorkspaceRef.current = workspaceKey;
    hydrateFromProfile(clientProfile);
  }, [clientProfile, workspaceId, hydrateFromProfile]);

  async function handleSave() {
    if (!profile || !clientProfile) return;
    setSaving(true);
    setError("");
    setSaved(false);

    const trimmedWarnPct = priceWarnPct.trim();
    const parsedWarnPct = trimmedWarnPct === "" ? 10 : parseFloat(trimmedWarnPct);
    if (!Number.isFinite(parsedWarnPct) || parsedWarnPct < 0 || parsedWarnPct > 100) {
      setError("กรุณากรอกเกณฑ์แจ้งเตือนราคาระหว่าง 0-100%");
      setSaving(false);
      return;
    }

    // Drop 'inherit' entries so only explicit overrides persist.
    const classicV2TypeFontScalesPayload = Object.fromEntries(
      Object.entries(classicV2TypeScales).map(([typeKey, scales]) => [
        typeKey,
        Object.fromEntries(
          Object.entries(scales).filter(([, v]) => v && v !== CLASSIC_V2_SECTION_INHERIT),
        ),
      ]),
    );

    const payload: Record<string, unknown> = {
      price_deviation_warn_pct: parsedWarnPct,
      require_dn_price_review: requireDnPriceReview,
      discounts_enabled: discountsEnabled,
      logo_url: logoKey,
      logo_size: logoSize,
      show_logo: showLogo,
      show_company_name: showCompanyName,
      logo_layout: logoLayout,
      pdf_template: pdfTemplate,
      classic_v2_full_page_header: classicV2FullPageHeader,
      classic_v2_hide_english_labels: classicV2HideEnglishLabels,
      classic_v2_compact_signature: classicV2CompactSignature,
      classic_v2_table_lines: classicV2TableLines,
      classic_v2_sign_every_page: classicV2SignEveryPage,
      classic_v2_regular_item_font: classicV2RegularItemFont,
      classic_v2_compact_dn: classicV2CompactDn,
      classic_v2_column_rules_continuous: classicV2ColumnRules,
      // Shared pdf_* (canonical) + classic_v2_* (kept in sync so a rollback to
      // the previous build, which reads classic_v2_*, loses nothing).
      pdf_font_scale: classicV2FontScale,
      pdf_section_font_scales: classicV2SectionScales,
      pdf_type_font_scales: classicV2TypeFontScalesPayload,
      classic_v2_font_scale: classicV2FontScale,
      classic_v2_section_font_scales: classicV2SectionScales,
      classic_v2_type_font_scales: classicV2TypeFontScalesPayload,
      classic_terms_by_type: termsByType,
      signature_url: signatureKey,
      stamp_url: stampKey,
      signature_scale: signatureScale,
      stamp_scale: stampScale,
      show_signature_on_wht: showSignatureOnWht,
      show_stamp_on_wht: showStampOnWht,
      delivery_note_show_full_totals: dnShowFullTotals,
      delivery_note_amount_display: dnAmountDisplay,
      show_signature_on_docs: !showSignatureMaster
        ? DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").reduce(
            (acc, t) => ({ ...acc, [t.key]: false }),
            {},
          )
        : DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").every(
              (t) => showSignatureOnDocs[t.key] !== false,
            )
          ? null
          : DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").reduce(
              (acc, t) => ({ ...acc, [t.key]: showSignatureOnDocs[t.key] !== false }),
              {} as Record<string, boolean>,
            ),
      show_stamp_on_docs: !showStampMaster
        ? DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").reduce(
            (acc, t) => ({ ...acc, [t.key]: false }),
            {},
          )
        : DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").every(
              (t) => showStampOnDocs[t.key] !== false,
            )
          ? null
          : DOC_VISIBILITY_TYPES.filter((t) => t.key !== "wht").reduce(
              (acc, t) => ({ ...acc, [t.key]: showStampOnDocs[t.key] !== false }),
              {} as Record<string, boolean>,
            ),
    };

    const activePayload: Record<string, unknown> = { ...payload };
    const strippedColumns: string[] = [];
    let { error: err } = await supabase
      .from("client_profiles")
      .update(activePayload)
      .eq("user_id", profile.id);

    // Schema lag: a pending migration in sql/ hasn't been applied yet, so
    // PostgREST rejects the whole PATCH with "Could not find the 'X' column
    // in the schema cache". Strip the unknown column and retry so an
    // unrelated change (e.g. pdf_template) still saves.
    for (let i = 0; i < 10 && err; i++) {
      const missing = /Could not find the '([^']+)' column/.exec(err.message || "")?.[1];
      if (!missing || !(missing in activePayload)) break;
      delete activePayload[missing];
      strippedColumns.push(missing);
      ({ error: err } = await supabase
        .from("client_profiles")
        .update(activePayload)
        .eq("user_id", profile.id));
    }
    if (!err && strippedColumns.length > 0) {
      toast.error("บันทึกแล้ว แต่บางค่าตั้งค่ายังไม่มีผล — กรุณารัน migration ที่ค้างอยู่ใน sql/");
    }

    if (err) {
      setError(err.message);
      toast.error(err.message);
    } else {
      const savedProfile = {
        ...clientProfile,
        ...activePayload,
        price_deviation_warn_pct: parsedWarnPct,
        require_dn_price_review: requireDnPriceReview,
        discounts_enabled: discountsEnabled,
      } as ClientProfile;
      setSaved(true);
      toast.success("บันทึกแล้ว");
      setClientProfile((prev) =>
        prev
          ? ({
              ...prev,
              ...activePayload,
              price_deviation_warn_pct: parsedWarnPct,
              require_dn_price_review: requireDnPriceReview,
              discounts_enabled: discountsEnabled,
            } as ClientProfile)
          : prev,
      );
      hydrateFromProfile(savedProfile);
    }
    setSaving(false);
  }

  async function saveAssetField(
    field: "logo_url" | "signature_url" | "stamp_url",
    key: string | null,
  ) {
    if (!profile || !clientProfile) return;

    setError("");
    setSaved(false);

    const payload: Record<string, unknown> = { [field]: key };
    if (field === "logo_url" && key) {
      payload.show_logo = true;
    }

    const { error: err } = await supabase
      .from("client_profiles")
      .update(payload)
      .eq("user_id", profile.id);

    if (err) {
      setError(err.message);
      toast.error(err.message);
      return;
    }

    setSaved(true);
    setClientProfile((prev) => (prev ? ({ ...prev, ...payload } as ClientProfile) : prev));
  }

  function applySignatureVisibility(on: boolean) {
    const next: Record<string, boolean> = {};
    DOC_VISIBILITY_TYPES.forEach((t) => {
      next[t.key] = on;
    });
    setShowSignatureOnDocs(next);
    setShowSignatureOnWht(on);
  }

  function applyStampVisibility(on: boolean) {
    const next: Record<string, boolean> = {};
    DOC_VISIBILITY_TYPES.forEach((t) => {
      next[t.key] = on;
    });
    setShowStampOnDocs(next);
    setShowStampOnWht(on);
  }

  function updateClassicOption<K extends keyof ClassicV2Options>(
    key: K,
    value: ClassicV2Options[K],
  ) {
    switch (key) {
      case "fullPageHeader":
        setClassicV2FullPageHeader(value as boolean);
        break;
      case "hideEnglishLabels":
        setClassicV2HideEnglishLabels(value as boolean);
        break;
      case "compactSignature":
        setClassicV2CompactSignature(value as boolean);
        break;
      case "signEveryPage":
        setClassicV2SignEveryPage(value as boolean);
        break;
      case "regularItemFont":
        setClassicV2RegularItemFont(value as boolean);
        break;
      case "compactDn":
        setClassicV2CompactDn(value as boolean);
        break;
      case "columnRules":
        setClassicV2ColumnRules(value as boolean);
        break;
      case "tableLines":
        setClassicV2TableLines(value as ClassicV2Options["tableLines"]);
        break;
    }
    setSaved(false);
  }

  function resetClassicOptions() {
    setClassicV2FullPageHeader(CLASSIC_V2_DEFAULT_OPTIONS.fullPageHeader);
    setClassicV2HideEnglishLabels(CLASSIC_V2_DEFAULT_OPTIONS.hideEnglishLabels);
    setClassicV2CompactSignature(CLASSIC_V2_DEFAULT_OPTIONS.compactSignature);
    setClassicV2SignEveryPage(CLASSIC_V2_DEFAULT_OPTIONS.signEveryPage);
    setClassicV2RegularItemFont(CLASSIC_V2_DEFAULT_OPTIONS.regularItemFont);
    setClassicV2CompactDn(CLASSIC_V2_DEFAULT_OPTIONS.compactDn);
    setClassicV2ColumnRules(CLASSIC_V2_DEFAULT_OPTIONS.columnRules);
    setClassicV2TableLines(CLASSIC_V2_DEFAULT_OPTIONS.tableLines);
    setSaved(false);
  }

  if (loading)
    return (
      <AppShell width="form" title="ตั้งค่า > รูปแบบเอกสาร">
        <SettingsPageSkeleton />
      </AppShell>
    );

  const sigSavedMap = clientProfile?.show_signature_on_docs as Record<string, boolean> | null;
  const stpSavedMap = clientProfile?.show_stamp_on_docs as Record<string, boolean> | null;
  const savedShowSignatureMaster =
    !sigSavedMap || !Object.values(sigSavedMap).every((v) => v === false);
  const savedShowStampMaster =
    !stpSavedMap || !Object.values(stpSavedMap).every((v) => v === false);
  const visibilityDirty = DOC_VISIBILITY_TYPES.some((t) => {
    if (t.key === "wht") {
      return (
        (showSignatureOnDocs[t.key] !== false) !==
          (clientProfile?.show_signature_on_wht !== false) ||
        (showStampOnDocs[t.key] !== false) !== (clientProfile?.show_stamp_on_wht !== false)
      );
    }
    return (
      (showSignatureOnDocs[t.key] !== false) !== (sigSavedMap?.[t.key] !== false) ||
      (showStampOnDocs[t.key] !== false) !== (stpSavedMap?.[t.key] !== false)
    );
  });

  const isDirty =
    pdfTemplate !== (clientProfile?.pdf_template || "modern") ||
    classicV2FullPageHeader !== (clientProfile?.classic_v2_full_page_header === true) ||
    classicV2HideEnglishLabels !== (clientProfile?.classic_v2_hide_english_labels === true) ||
    classicV2CompactSignature !== (clientProfile?.classic_v2_compact_signature === true) ||
    classicV2TableLines !== (clientProfile?.classic_v2_table_lines ?? "all") ||
    classicV2SignEveryPage !== (clientProfile?.classic_v2_sign_every_page === true) ||
    classicV2RegularItemFont !== (clientProfile?.classic_v2_regular_item_font === true) ||
    classicV2CompactDn !== (clientProfile?.classic_v2_compact_dn === true) ||
    classicV2ColumnRules !== (clientProfile?.classic_v2_column_rules_continuous === true) ||
    classicV2FontScale !==
      (clientProfile?.pdf_font_scale ?? clientProfile?.classic_v2_font_scale ?? "normal") ||
    JSON.stringify(classicV2TypeScales) !==
      JSON.stringify(
        clientProfile?.pdf_type_font_scales ?? clientProfile?.classic_v2_type_font_scales ?? {},
      ) ||
    CLASSIC_V2_SECTION_FONT_KEYS.some(
      (key) =>
        (classicV2SectionScales[key] || CLASSIC_V2_SECTION_INHERIT) !==
        ((clientProfile?.pdf_section_font_scales ??
          clientProfile?.classic_v2_section_font_scales)?.[key] || CLASSIC_V2_SECTION_INHERIT),
    ) ||
    JSON.stringify(termsByType) !== JSON.stringify(clientProfile?.classic_terms_by_type || {}) ||
    logoKey !== (clientProfile?.logo_url ?? null) ||
    logoSize !== (clientProfile?.logo_size || LOGO_DEFAULT_SIZE) ||
    showLogo !== (clientProfile?.show_logo !== false) ||
    showCompanyName !== (clientProfile?.show_company_name !== false) ||
    logoLayout !== (clientProfile?.logo_layout === "above" ? "above" : "left") ||
    signatureKey !== (clientProfile?.signature_url ?? null) ||
    stampKey !== (clientProfile?.stamp_url ?? null) ||
    signatureScale !== (clientProfile?.signature_scale || "medium") ||
    stampScale !== (clientProfile?.stamp_scale || "medium") ||
    showSignatureMaster !== savedShowSignatureMaster ||
    showStampMaster !== savedShowStampMaster ||
    showSignatureOnWht !== (clientProfile?.show_signature_on_wht !== false) ||
    showStampOnWht !== (clientProfile?.show_stamp_on_wht !== false) ||
    visibilityDirty ||
    dnShowFullTotals !== (clientProfile?.delivery_note_show_full_totals === true) ||
    dnAmountDisplay !== (clientProfile?.delivery_note_amount_display ?? null) ||
    requireDnPriceReview !== (clientProfile?.require_dn_price_review === true) ||
    discountsEnabled !== (clientProfile?.discounts_enabled !== false) ||
    priceWarnPct !==
      (clientProfile?.price_deviation_warn_pct != null
        ? String(clientProfile.price_deviation_warn_pct)
        : "10");

  const classicOptions: ClassicV2Options = {
    fullPageHeader: classicV2FullPageHeader,
    hideEnglishLabels: classicV2HideEnglishLabels,
    compactSignature: classicV2CompactSignature,
    signEveryPage: classicV2SignEveryPage,
    regularItemFont: classicV2RegularItemFont,
    compactDn: classicV2CompactDn,
    columnRules: classicV2ColumnRules,
    tableLines: classicV2TableLines,
  };

  return (
    <AppShell width="form" title="ตั้งค่า > รูปแบบเอกสาร">
      <div className="space-y-4">
        <SettingsTabs activePath="/settings/documents" />
        <DocumentsSectionNav />

        <HeaderSettingsSection
          profileUserId={profile?.id ?? null}
          logoKey={logoKey}
          logoSize={logoSize}
          showLogo={showLogo}
          showCompanyName={showCompanyName}
          logoLayout={logoLayout}
          onLogoChange={(k) => {
            setLogoKey(k);
            if (k) setShowLogo(true);
            void saveAssetField("logo_url", k);
          }}
          onLogoSizeChange={(v) => {
            setLogoSize(v);
            setSaved(false);
          }}
          onLogoLayoutChange={(v) => {
            setLogoLayout(v);
            setSaved(false);
          }}
          onShowLogoChange={(checked) => {
            setShowLogo(checked);
            setSaved(false);
          }}
          onShowCompanyNameChange={(checked) => {
            setShowCompanyName(checked);
            setSaved(false);
          }}
        />

        <section id="documents-print" className="scroll-mt-32">
          <SectionCard
            title="เทมเพลตและการพิมพ์"
            description="รูปแบบเอกสารและขนาดตัวอักษรสำหรับเอกสารใหม่"
            icon={<LayoutTemplate className="h-5 w-5" aria-hidden="true" />}
          >
            <TemplateSettings
              pdfTemplate={pdfTemplate}
              hasClassicV2={hasClassicV2}
              onTemplateChange={(value) => {
                if (value === pdfTemplate) return;
                setPdfTemplate(value);
                setSaved(false);
              }}
              classicOptions={classicOptions}
              onClassicOptionChange={updateClassicOption}
              onResetClassicOptions={resetClassicOptions}
            />
            <div className="mt-4 border-t border-line-faint pt-4">
              <FontScaleSettings
                pdfTemplate={pdfTemplate}
                classicV2FontScale={classicV2FontScale}
                classicV2SectionScales={classicV2SectionScales}
                classicV2TypeScales={classicV2TypeScales}
                scaleTab={scaleTab}
                onScaleTabChange={(tab) => {
                  setScaleTab(tab);
                  setSaved(false);
                }}
                onFontScaleChange={(v) => {
                  setClassicV2FontScale(v);
                  setSaved(false);
                }}
                onSectionScalesChange={(next) => {
                  setClassicV2SectionScales(next);
                  setSaved(false);
                }}
                onTypeScalesChange={(next) => {
                  setClassicV2TypeScales(next);
                  setSaved(false);
                }}
              />
            </div>
          </SectionCard>
        </section>

        <section id="documents-content" className="scroll-mt-32">
          <SectionCard
            title="ข้อความ ลายเซ็น และตราประทับ"
            description="ข้อความท้ายเอกสารและลายเซ็น/ตราประทับสำหรับเอกสารใหม่"
            icon={<FileSignature className="h-5 w-5" aria-hidden="true" />}
          >
            <TermsSettings
              termsByType={termsByType}
              termsTab={termsTab}
              savedTermsByType={
                (clientProfile?.classic_terms_by_type as Record<string, string> | null) ?? null
              }
              legacyTerms={clientProfile?.classic_terms}
              onTermsTabChange={setTermsTab}
              onTermsChange={(value) => {
                setTermsByType({ ...termsByType, [termsTab]: value });
                setSaved(false);
              }}
            />
            {profile ? (
              <div className="mt-4 border-t border-line-faint pt-4">
                <SignatureStampSettings
                  userId={profile.id}
                  signature={{
                    key: signatureKey,
                    scale: signatureScale,
                    master: showSignatureMaster,
                    onDocs: showSignatureOnDocs,
                    onKeyChange: (k) => {
                      setSignatureKey(k);
                      void saveAssetField("signature_url", k);
                    },
                    onScaleChange: (v) => {
                      setSignatureScale(v);
                      setSaved(false);
                    },
                    onMasterChange: (on) => {
                      setShowSignatureMaster(on);
                      applySignatureVisibility(on);
                      setSaved(false);
                    },
                    onDocToggle: (key, checked) => {
                      setShowSignatureOnDocs({ ...showSignatureOnDocs, [key]: checked });
                      if (key === "wht") setShowSignatureOnWht(checked);
                    },
                    onSelectAll: () => applySignatureVisibility(true),
                    onClear: () => applySignatureVisibility(false),
                  }}
                  stamp={{
                    key: stampKey,
                    scale: stampScale,
                    master: showStampMaster,
                    onDocs: showStampOnDocs,
                    onKeyChange: (k) => {
                      setStampKey(k);
                      void saveAssetField("stamp_url", k);
                    },
                    onScaleChange: (v) => {
                      setStampScale(v);
                      setSaved(false);
                    },
                    onMasterChange: (on) => {
                      setShowStampMaster(on);
                      applyStampVisibility(on);
                      setSaved(false);
                    },
                    onDocToggle: (key, checked) => {
                      setShowStampOnDocs({ ...showStampOnDocs, [key]: checked });
                      if (key === "wht") setShowStampOnWht(checked);
                    },
                    onSelectAll: () => applyStampVisibility(true),
                    onClear: () => applyStampVisibility(false),
                  }}
                />
              </div>
            ) : null}
          </SectionCard>
        </section>

        <DefaultsSettings
          dnAmountDisplay={dnAmountDisplay}
          dnShowFullTotals={dnShowFullTotals}
          requireDnPriceReview={requireDnPriceReview}
          discountsEnabled={discountsEnabled}
          priceWarnPct={priceWarnPct}
          onDnAmountDisplayChange={(v) => {
            setDnAmountDisplay(v);
            setSaved(false);
          }}
          onDnShowFullTotalsChange={(checked) => {
            setDnShowFullTotals(checked);
            setSaved(false);
          }}
          onRequireDnPriceReviewChange={(checked) => {
            setRequireDnPriceReview(checked);
            setSaved(false);
          }}
          onDiscountsEnabledChange={(checked) => {
            setDiscountsEnabled(checked);
            setSaved(false);
          }}
          onPriceWarnPctChange={(value) => {
            setPriceWarnPct(value);
            setSaved(false);
          }}
        />

        <SaveBar
          tone={error ? "error" : isDirty ? "dirty" : saved ? "success" : "muted"}
          label={
            error ||
            (isDirty ? "ยังไม่ได้บันทึก" : saved ? "บันทึกแล้ว" : "การตั้งค่าทั้งหมดถูกบันทึกแล้ว")
          }
          onSave={handleSave}
          saving={saving}
          onDiscard={isDirty && !saving ? () => hydrateFromProfile() : undefined}
        />
      </div>
    </AppShell>
  );
}
