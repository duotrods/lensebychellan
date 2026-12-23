/* eslint-disable no-undef */
const { onCall, HttpsError, onRequest } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");
const PDFDocument = require("pdfkit");
const {
  INCIDENT_ALERT_RECIPIENTS,
  AVERA_REPORT_SCHEMES,
  AVERA_REPORT_RECIPIENT,
  LENSEASSIST_REPORT_RECIPIENT,
  WIDELOAD_REPORT_SCHEMES,
  WIDELOAD_REPORT_RECIPIENT,
  CCTV_FAULT_ALERT_RECIPIENTS,
  A66_UPTIME_REPORT_RECIPIENT,
  HOLIDAY_RESET_ALERT_RECIPIENT,
  SMTP_SENDER,
  SMTP_USER,
} = require("./emailConfig");
const {
  getRecipients,
  getReportRecipients,
  sendsAllCctvFaults,
  sendsReport,
  getUptimeSchemes,
} = require("./schemeAlerts");

admin.initializeApp();

// Report fields come from the caller's browser: escape them before they go into email HTML.
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const smtpPass = defineSecret("SMTP_PASS");

// Two-factor auth callables (see mfa.js / mfaLogic.js)
Object.assign(exports, require("./mfa")({ admin, smtpPass, SMTP_USER, SMTP_SENDER }));

// Server-side sign-up: the only place a users/{uid} doc is created (see signup.js)
Object.assign(exports, require("./signup")({ admin }));

// Presigned R2 upload URLs, so the R2 key stays off the browser (see r2Upload.js)
Object.assign(exports, require("./r2Upload")({ admin }));

// Admin + internal staff proxy to K2's live operator locations (see getResponderLocations.js)
exports.getResponderLocations = require("./getResponderLocations").getResponderLocations;

// Logo embedded as base64 so the Cloud Function doesn't need file system access
const fs = require("fs");
const path = require("path");
const LOGO_B64 = fs.readFileSync(path.join(__dirname, "chellanpng.png")).toString("base64");

const BASE_URL = (process.env.INCIDENT_BASE_URL || "http://localhost:5173").replace(/\/+$/, "");

/**
 * Generates a PDF buffer for an incident report using pdfkit.
 * Layout mirrors the frontend jsPDF version in pdfGenerator.js.
 */
function generateIncidentPDF(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
    });
    const buffers = [];
    doc.on("data", (chunk) => buffers.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(buffers)));
    doc.on("error", reject);

    // All measurements in mm converted to points (1mm = 2.8346pt) to exactly match jsPDF frontend
    const MM = 2.8346;
    const PW = 595.28;
    const PH = 841.89;
    const M = 20 * MM;   // 20mm margin = 56.7pt
    const CW = PW - M * 2;
    const TEAL = "#00BAA8";

    const now = new Date();
    const genDate = now.toLocaleDateString("en-GB");
    const genTime = now.toLocaleTimeString("en-GB");

    // yPosition starts at 50mm (matching jsPDF yPosition = 50 after header)
    let y = 50 * MM;

    doc.on("pageAdded", () => {
      y = 20 * MM;
      doc.y = y;
    });

    const sync = () => { doc.y = y; };

    const checkBreak = (neededMM = 14) => {
      if (y + neededMM * MM > PH - 15 * MM) {
        doc.addPage();
        y = 20 * MM;
        doc.y = y;
      }
    };

    // ── HEADER ── exact match to jsPDF frontend ──────────────────────────────
    // Frontend: white rect height=40mm, logo 50×25mm centered at y=5mm,
    // "LENSE BY CHELLAN" bold 14pt at y=35mm, then yPosition=50mm
    doc.rect(0, 0, PW, 40 * MM).fill("#FFFFFF");

    const logoW = 50 * MM;   // 50mm
    const logoH = 25 * MM;   // 25mm
    const logoX = (PW - logoW) / 2;
    try {
      doc.image(Buffer.from(LOGO_B64, "base64"), logoX, 5 * MM, {
        width: logoW,
        height: logoH,
      });
    } catch {
      // fallback — white space only
    }

    doc
      .fontSize(14)
      .fillColor("#000000")
      .font("Helvetica-Bold")
      .text("LENSE BY CHELLAN", 0, 35 * MM, { align: "center", width: PW, lineBreak: false });

    // ── REPORT TITLE BANNER ── matches frontend exactly ──────────────────────
    // Frontend: doc.setFillColor(240,240,240); doc.rect(margin, yPosition-5, contentWidth, 12, "F")
    // doc.text("Incident Report", margin+5, yPosition+3, fontSize=14 bold); yPosition+=15
    doc.rect(M, y - 5 * MM, CW, 12 * MM).fill("#F0F0F0");
    doc
      .fontSize(14)
      .fillColor("#000000")
      .font("Helvetica-Bold")
      .text("Incident Report", M + 5 * MM, y + 1 * MM, { width: CW, lineBreak: false });
    y += 15 * MM;
    sync();

    // Reference number
    if (report.referenceId) {
      doc
        .fontSize(10)
        .fillColor("#646464")
        .font("Helvetica")
        .text(`Reference Number: ${report.referenceId}`, M, y, { lineBreak: false });
      y += 6 * MM;
      sync();
    }

    // Generated timestamp
    doc
      .fontSize(9)
      .fillColor("#787878")
      .font("Helvetica")
      .text(`Generated: ${genDate} at ${genTime}`, M, y, { lineBreak: false });
    y += 10 * MM;
    sync();

    // Teal divider
    doc.moveTo(M, y).lineTo(PW - M, y).strokeColor(TEAL).lineWidth(0.5).stroke();
    y += 12 * MM;
    sync();

    // ── HELPERS ──────────────────────────────────────────────────────────────
    const addSectionHeader = (title) => {
      checkBreak(14);
      // Frontend: rect at yPosition-2, height 8, teal; text at margin+3, yPosition+4; y+=12
      doc.rect(M, y - 2 * MM, CW, 8 * MM).fill(TEAL);
      doc
        .fontSize(10)
        .fillColor("#FFFFFF")
        .font("Helvetica-Bold")
        .text(title, M + 3 * MM, y + 2 * MM, { width: CW - 6 * MM, lineBreak: false });
      y += 12 * MM;
      sync();
      doc.fillColor("#000000");
    };

    const addField = (label, value) => {
      if (value === undefined || value === null || value === "") return;
      checkBreak(7);
      const rowY = y;
      // Frontend: label at margin, value at margin+50mm; label width = 49mm, value width = contentWidth-50mm
      doc
        .fontSize(10)
        .fillColor("#3C3C3C")
        .font("Helvetica-Bold")
        .text(`${label}:`, M, rowY, { width: 49 * MM, lineBreak: false });
      doc
        .font("Helvetica")
        .fillColor("#000000")
        .text(value.toString(), M + 50 * MM, rowY, { width: CW - 50 * MM });
      y = Math.max(doc.y, rowY + 7 * MM) + 0.5 * MM;
      sync();
    };

    // ── BASIC INFORMATION ────────────────────────────────────────────────────
    addSectionHeader("BASIC INFORMATION");
    addField("Report Date", report.date || "N/A");
    addField("Time Spotted", report.timeSpotted || "N/A");
    addField("Scheme/Location", report.scheme || "N/A");
    y += 3 * MM;
    sync();

    // ── REPORT DETAILS ───────────────────────────────────────────────────────
    addSectionHeader("REPORT DETAILS");
    if (report.section) addField("Section", report.section);
    if (report.weatherConditions)
      addField("Weather Conditions", report.weatherConditions);
    if (report.trafficConditions)
      addField("Traffic Conditions", report.trafficConditions);
    if (report.nhLog) addField("NH Log", report.nhLog);
    if (report.collarNumber) addField("Collar Number", report.collarNumber);
    addField("Incursion", report.incursion || "NO");
    addField(
      "Incursion to Gain Benefit",
      report.incursionToGainAdvantage || "NO",
    );
    addField("Asset Damage?", report.propertyDamage ? "Yes" : "No");
    if (report.propertyDamage && report.assetType)
      addField("Asset Type", report.assetType);
    if (report.propertyDamage && report.damageType)
      addField("Damage Type", report.damageType);
    if (report.reportedBy) addField("Reported By", report.reportedBy);
    if (report.cameraNumber) addField("Camera Number", report.cameraNumber);
    if (report.markerPost) addField("Marker Post", report.markerPost);
    if (report.track) addField("Track", report.track);
    if (report.incidentType) addField("Incident Type", report.incidentType);
    if (report.fault) addField("Fault", report.fault);
    if (report.affectedLanes && report.affectedLanes.length > 0) {
      addField("Affected Lanes", report.affectedLanes.join(", "));
    }
    if (report.emergencyServices && report.emergencyServices.length > 0) {
      addField("Emergency Services", report.emergencyServices.join(", "));
    }
    if (report.recoveryRequested) {
      const r = report.recoveryRequested;
      const parts = [];
      if (r.light) parts.push(`Light: ${r.light}`);
      if (r.heavy) parts.push(`Heavy: ${r.heavy}`);
      if (r.ipv) parts.push(`IPV: ${r.ipv}`);
      if (r.hetos) parts.push(`HETOS: ${r.hetos}`);
      if (parts.length > 0) addField("Recovery Requested", parts.join(", "));
    }
    y += 3 * MM;
    sync();

    // ── TIME INFORMATION ─────────────────────────────────────────────────────
    addSectionHeader("TIME INFORMATION");
    if (report.timeSpotted) addField("Time Spotted", report.timeSpotted);
    if (report.timeOnSite) addField("Time On Site", report.timeOnSite);
    if (report.timeCleared) addField("Time Cleared", report.timeCleared);
    if (report.closedLogCollar)
      addField("Closed Log Collar Number", report.closedLogCollar);
    y += 3 * MM;
    sync();

    // ── VEHICLES INVOLVED ────────────────────────────────────────────────────
    if (
      report.vehicles &&
      report.vehicles.some((v) => v.type || v.make || v.model || v.vin)
    ) {
      addSectionHeader("VEHICLES INVOLVED");
      report.vehicles.forEach((v, i) => {
        if (v.type || v.make || v.model || v.vin) {
          const vehicleStr = [v.type, v.make, v.model, v.vin]
            .filter(Boolean)
            .join(" | ");
          addField(`Vehicle ${i + 1}`, vehicleStr);
        }
      });
      y += 3 * MM;
      sync();
    }

    // ── DESCRIPTION ──────────────────────────────────────────────────────────
    if (report.description) {
      addSectionHeader("DESCRIPTION");
      checkBreak(10);
      doc
        .fontSize(10)
        .fillColor("#000000")
        .font("Helvetica")
        .text(report.description, M, y, { width: CW });
      y = doc.y + 8 * MM;
      sync();
    }

    // ── REPORT INFORMATION ───────────────────────────────────────────────────
    y += 5 * MM;
    addSectionHeader("REPORT INFORMATION");
    const submitter =
      report.submittedBy?.name ||
      report.submittedBy ||
      report.firstName ||
      "N/A";
    addField("Submitted By", submitter);
    if (report.lastEditedBy?.name)
      addField("Last Edited By", report.lastEditedBy.name);

    // ── FOOTER on every page ─────────────────────────────────────────────────
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    for (let i = 0; i < totalPages; i++) {
      doc.switchToPage(range.start + i);
      doc
        .moveTo(M, PH - 10 * MM)
        .lineTo(PW - M, PH - 10 * MM)
        .strokeColor("#C8C8C8")
        .lineWidth(0.3)
        .stroke();
      doc
        .fontSize(8)
        .fillColor("#808080")
        .font("Helvetica")
        .text(`Generated on ${genDate} at ${genTime}`, M, PH - 7 * MM, {
          width: CW / 2,
          lineBreak: false,
        });
      doc.text(`Page ${i + 1} of ${totalPages}`, M + CW / 2, PH - 7 * MM, {
        align: "right",
        width: CW / 2,
        lineBreak: false,
      });
    }

    doc.end();
  });
}

// Scheme documents and their admin-only alert recipients, cached briefly so a burst of
// reports doesn't re-read them. A failed read falls back to the static emailConfig.js
// values, so an outage never stops alerts.
const SCHEME_ALERT_CACHE_MS = 60 * 1000;
let schemeAlertCache = null;

async function loadSchemeAlertData() {
  if (schemeAlertCache && Date.now() - schemeAlertCache.at < SCHEME_ALERT_CACHE_MS) {
    return schemeAlertCache.data;
  }
  try {
    const db = admin.firestore();
    const [schemeSnap, alertSnap] = await Promise.all([
      db.collection("schemes").get(),
      db.collection("schemeAlerts").get(),
    ]);
    const data = {
      schemes: schemeSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      alerts: Object.fromEntries(alertSnap.docs.map((d) => [d.id, d.data()])),
    };
    schemeAlertCache = { at: Date.now(), data };
    return data;
  } catch (error) {
    console.error("Could not load scheme alert settings, using static config:", error);
    return { schemes: [], alerts: {} };
  }
}

/**
 * Returns the list of recipients for a report's scheme (recipients saved in the admin
 * page, else the static emailConfig.js entry, else the default).
 */
async function getRecipientsForScheme(scheme, schemeId) {
  const { schemes, alerts } = await loadSchemeAlertData();
  return getRecipients({
    kind: "incident",
    scheme,
    schemeId,
    schemes,
    alerts,
    staticRecipients: INCIDENT_ALERT_RECIPIENTS,
  });
}

/**
 * Callable function to send alert emails when an incident report contains
 * an incursion (YES), an incursion to gain advantage (YES), or asset damage.
 * Includes a PDF attachment matching the frontend report layout. Recipients
 * are hardcoded per scheme, server-side only.
 */
const INCIDENT_ALERT_ALLOWED_ROLES = ["staff", "thirdpartystaff", "admin"];

// Caps how many times a single user can trigger sendIncidentAlertNotification
// within a rolling window — bounds the damage from a compromised/careless
// account or a runaway retry loop, independent of the role check above.
const RATE_LIMIT_MAX_CALLS = 15;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Throws HttpsError("resource-exhausted") if `uid` has already made
 * RATE_LIMIT_MAX_CALLS calls within the current rolling window; otherwise
 * records this call. Uses a transaction so concurrent calls from the same
 * user can't both read a stale count and both slip through.
 */
async function checkRateLimit(uid) {
  const rateLimitRef = admin.firestore().collection("rateLimits").doc(uid);
  const now = Date.now();

  await admin.firestore().runTransaction(async (transaction) => {
    const doc = await transaction.get(rateLimitRef);
    const data = doc.exists ? doc.data() : null;

    if (!data || now - data.windowStart > RATE_LIMIT_WINDOW_MS) {
      transaction.set(rateLimitRef, { windowStart: now, count: 1 });
      return;
    }

    if (data.count >= RATE_LIMIT_MAX_CALLS) {
      throw new HttpsError(
        "resource-exhausted",
        "Too many alert requests — please wait a few minutes and try again.",
      );
    }

    transaction.update(rateLimitRef, { count: admin.firestore.FieldValue.increment(1) });
  });
}

exports.sendIncidentAlertNotification = onCall(
  // Building the incident PDF used 270 MiB on staging, over the 256 MiB default.
  { secrets: [smtpPass], memory: "512MiB" },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError(
        "unauthenticated",
        "User must be authenticated to send notifications",
      );
    }

    const callerDoc = await admin
      .firestore()
      .collection("users")
      .doc(request.auth.uid)
      .get();

    if (
      !callerDoc.exists ||
      !INCIDENT_ALERT_ALLOWED_ROLES.includes(callerDoc.data().role)
    ) {
      throw new HttpsError(
        "permission-denied",
        "Only staff can send incident alert notifications",
      );
    }

    await checkRateLimit(request.auth.uid);

    const { reportData, isUpdate } = request.data;

    if (!reportData) {
      throw new HttpsError("invalid-argument", "Report data is required");
    }

    const hasIncursion = reportData.incursion === "YES";
    const hasIncursionToGainAdvantage =
      reportData.incursionToGainAdvantage === "YES";
    const hasAssetDamage = reportData.propertyDamage === true;
    const incursionEscalated = hasIncursion && hasIncursionToGainAdvantage;
    const scheme = reportData.scheme || "Unknown Scheme";
    const schemeData = await loadSchemeAlertData();
    const averaTrigger =
      reportData.reportedBy === "Avera" &&
      sendsReport({
        kind: "avera",
        scheme,
        schemeId: reportData.schemeId,
        schemes: schemeData.schemes,
        staticSchemes: AVERA_REPORT_SCHEMES,
      });
    const reportRecipients = (kind, fallback) =>
      getReportRecipients({
        kind,
        scheme,
        schemeId: reportData.schemeId,
        schemes: schemeData.schemes,
        alerts: schemeData.alerts,
        fallback,
      });
    const averaRecipients = reportRecipients("avera", AVERA_REPORT_RECIPIENT);
    const wideloadRecipients = reportRecipients("wideload", WIDELOAD_REPORT_RECIPIENT);
    const lenseAssistRecipients = reportRecipients("lenseAssist", LENSEASSIST_REPORT_RECIPIENT);
    const lenseAssistTrigger =
      reportData.reportedBy === "Lense Assist" &&
      sendsReport({
        kind: "lenseAssist",
        scheme,
        schemeId: reportData.schemeId,
        schemes: schemeData.schemes,
        defaultOn: true,
      });
    const wideloadTrigger =
      reportData.incidentType === "Wideload" &&
      sendsReport({
        kind: "wideload",
        scheme,
        schemeId: reportData.schemeId,
        schemes: schemeData.schemes,
        staticSchemes: WIDELOAD_REPORT_SCHEMES,
      });

    if (!incursionEscalated && !hasAssetDamage && !averaTrigger && !lenseAssistTrigger && !wideloadTrigger) {
      return {
        success: true,
        message: "No alert triggers present",
        emailsSent: 0,
      };
    }

    const triggers = [];
    if (incursionEscalated) triggers.push("Incursion", "Incursion to Gain Benefit");
    if (hasAssetDamage) triggers.push("Asset Damage");
    if (averaTrigger) triggers.push("Avera Report");
    if (lenseAssistTrigger) triggers.push("Lense Assist Report");
    if (wideloadTrigger) triggers.push("Wideload Report");
    const triggerLabel = triggers.join(" & ");

    // Generate the PDF once — shared by both trigger blocks below.
    const pdfBuffer = await generateIncidentPDF({
      ...reportData,
      submittedBy: reportData.submittedBy || request.auth.token?.name || "N/A",
    });

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: SMTP_USER,
        pass: smtpPass.value(),
      },
    });

    const reportLink = reportData.id
      ? `${BASE_URL}/dashboard/client/reports/incident/${reportData.id}`
      : null;

    const pdfFilename = `incident-report-${reportData.referenceId || Date.now()}.pdf`;

    let alertRecipients = [];
    let alertEmailsSent = 0;
    const alertTriggerLabel = [
      incursionEscalated ? "Incursion & Incursion to Gain Benefit" : null,
      hasAssetDamage ? "Asset Damage" : null,
    ]
      .filter(Boolean)
      .join(" & ");

    // Block A — existing incursion / asset-damage alert to scheme recipients.
    if (incursionEscalated || hasAssetDamage) {
      alertRecipients = await getRecipientsForScheme(scheme, reportData.schemeId);

      if (alertRecipients.length === 0) {
        console.log(`No recipients configured for scheme: ${scheme}`);
      } else {
        const subject = `${isUpdate ? "[UPDATED] " : ""}ALERT: ${alertTriggerLabel} — ${scheme} — ${reportData.referenceId || "New Report"}`;

        const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #dc2626; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">Incident Alert</h1>
          <p style="margin: 5px 0 0 0; font-size: 16px;">${esc(alertTriggerLabel)} Reported</p>
        </div>

        <div style="padding: 20px; background-color: #f9fafb;">
          <div style="padding: 12px; background-color: #fee2e2; border-left: 4px solid #dc2626; border-radius: 4px; margin-bottom: 20px;">
            <strong style="color: #991b1b;">Triggers:</strong>
            <ul style="margin: 8px 0 0 0; padding-left: 20px; color: #991b1b;">
              ${hasIncursion ? "<li>Incursion: YES</li>" : ""}
              ${hasIncursionToGainAdvantage ? "<li>Incursion to Gain Benefit: YES</li>" : ""}
              ${hasAssetDamage ? `<li>Asset Damage: ${esc(reportData.assetType || "N/A")} — ${esc(reportData.damageType || "N/A")}</li>` : ""}
            </ul>
          </div>

          <h2 style="color: #374151; border-bottom: 2px solid #dc2626; padding-bottom: 10px;">
            Incident Details
          </h2>

          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Reference ID:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.referenceId || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Scheme:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(scheme)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Section:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.section || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Date:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.date || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Marker Post:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.markerPost || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Incident Type:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.incidentType || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">NH Log:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.nhLog || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Submitted By:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.submittedBy || "N/A")}</td>
            </tr>
          </table>

          ${reportData.description
        ? `
          <h3 style="color: #374151; margin-top: 20px;">Description</h3>
          <p style="background-color: white; padding: 15px; border-radius: 8px; color: #374151;">
            ${esc(reportData.description)}
          </p>`
        : ""
      }

          ${reportLink ? `
          <div style="text-align: center; margin: 24px 0;">
            <a href="${reportLink}"
               style="background-color: #00BAA8; color: white; padding: 12px 28px;
                      text-decoration: none; border-radius: 6px; font-weight: bold;
                      font-size: 14px; display: inline-block;">
              View Full Report
            </a>
            <p style="margin-top: 8px; color: #6b7280; font-size: 12px;">
              You may need to log in to view the report.
            </p>
          </div>` : ""}

          <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
            The full incident report is attached as a PDF.
          </p>
        </div>

        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated alert from LENSE by Chellan</p>
        </div>
      </div>
    `;

        const emailPromises = alertRecipients.map((recipient) =>
          transporter
            .sendMail({
              from: SMTP_SENDER,
              to: recipient,
              subject,
              html: htmlContent,
              attachments: [
                {
                  filename: pdfFilename,
                  content: pdfBuffer,
                  contentType: "application/pdf",
                },
              ],
            })
            .then(() => {
              console.log(`Incident alert sent to ${recipient} (${scheme})`);
            })
            .catch((err) => {
              console.error(`Failed to send incident alert to ${recipient}:`, err);
            }),
        );

        await Promise.all(emailPromises);
        alertEmailsSent = alertRecipients.length;
      }
    }

    // Block B — dedicated "Avera" report email, independent of the alert above.
    let averaEmailsSent = 0;
    if (averaTrigger) {
      const averaSubject = `${isUpdate ? "[UPDATED] " : ""}Incident Report (Reported by Avera) — ${scheme} — ${reportData.referenceId || "New Report"}`;

      const averaHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #00BAA8; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">New Incident Report</h1>
          <p style="margin: 5px 0 0 0; font-size: 16px;">Reported by Avera — ${esc(scheme)}</p>
        </div>

        <div style="padding: 20px; background-color: #f9fafb;">
          <h2 style="color: #374151; border-bottom: 2px solid #00BAA8; padding-bottom: 10px;">
            Incident Details
          </h2>

          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Reference ID:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.referenceId || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Scheme:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(scheme)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Date:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.date || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Marker Post:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.markerPost || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Incident Type:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.incidentType || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Submitted By:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.submittedBy || "N/A")}</td>
            </tr>
          </table>

          ${reportLink ? `
          <div style="text-align: center; margin: 24px 0;">
            <a href="${reportLink}"
               style="background-color: #00BAA8; color: white; padding: 12px 28px;
                      text-decoration: none; border-radius: 6px; font-weight: bold;
                      font-size: 14px; display: inline-block;">
              View Full Report
            </a>
            <p style="margin-top: 8px; color: #6b7280; font-size: 12px;">
              You may need to log in to view the report.
            </p>
          </div>` : ""}

          <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
            The full incident report is attached as a PDF.
          </p>
        </div>

        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated notification from LENSE by Chellan</p>
        </div>
      </div>
    `;

      try {
        await transporter.sendMail({
          from: SMTP_SENDER,
          to: averaRecipients,
          subject: averaSubject,
          html: averaHtml,
          attachments: [
            {
              filename: pdfFilename,
              content: pdfBuffer,
              contentType: "application/pdf",
            },
          ],
        });
        averaEmailsSent = 1;
        console.log(`Avera report email sent to ${averaRecipients.join(", ")} (${scheme})`);
      } catch (err) {
        console.error("Failed to send Avera report email:", err);
      }
    }

    // Block C — dedicated "Lense Assist" report email, independent of the blocks above.
    let lenseAssistEmailsSent = 0;
    if (lenseAssistTrigger) {
      const lenseAssistSubject = `${isUpdate ? "[UPDATED] " : ""}Incident Report (Reported by Lense Assist) — ${scheme} — ${reportData.referenceId || "New Report"}`;

      const lenseAssistHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #00BAA8; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">New Incident Report</h1>
          <p style="margin: 5px 0 0 0; font-size: 16px;">Reported by Lense Assist — ${esc(scheme)}</p>
        </div>

        <div style="padding: 20px; background-color: #f9fafb;">
          <h2 style="color: #374151; border-bottom: 2px solid #00BAA8; padding-bottom: 10px;">
            Incident Details
          </h2>

          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Reference ID:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.referenceId || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Scheme:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(scheme)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Date:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.date || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Marker Post:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.markerPost || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Incident Type:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.incidentType || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Submitted By:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.submittedBy || "N/A")}</td>
            </tr>
          </table>

          ${reportLink ? `
          <div style="text-align: center; margin: 24px 0;">
            <a href="${reportLink}"
               style="background-color: #00BAA8; color: white; padding: 12px 28px;
                      text-decoration: none; border-radius: 6px; font-weight: bold;
                      font-size: 14px; display: inline-block;">
              View Full Report
            </a>
            <p style="margin-top: 8px; color: #6b7280; font-size: 12px;">
              You may need to log in to view the report.
            </p>
          </div>` : ""}

          <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
            The full incident report is attached as a PDF.
          </p>
        </div>

        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated notification from LENSE by Chellan</p>
        </div>
      </div>
    `;

      try {
        await transporter.sendMail({
          from: SMTP_SENDER,
          to: lenseAssistRecipients,
          subject: lenseAssistSubject,
          html: lenseAssistHtml,
          attachments: [
            {
              filename: pdfFilename,
              content: pdfBuffer,
              contentType: "application/pdf",
            },
          ],
        });
        lenseAssistEmailsSent = 1;
        console.log(`Lense Assist report email sent to ${lenseAssistRecipients.join(", ")} (${scheme})`);
      } catch (err) {
        console.error("Failed to send Lense Assist report email:", err);
      }
    }

    // Block D — dedicated "Wideload" report email, independent of the blocks above.
    let wideloadEmailsSent = 0;
    if (wideloadTrigger) {
      const wideloadSubject = `${isUpdate ? "[UPDATED] " : ""}Incident Report (Wideload) — ${scheme} — ${reportData.referenceId || "New Report"}`;

      const wideloadHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #00BAA8; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">New Incident Report</h1>
          <p style="margin: 5px 0 0 0; font-size: 16px;">Wideload — ${esc(scheme)}</p>
        </div>

        <div style="padding: 20px; background-color: #f9fafb;">
          <h2 style="color: #374151; border-bottom: 2px solid #00BAA8; padding-bottom: 10px;">
            Incident Details
          </h2>

          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Reference ID:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.referenceId || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Scheme:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(scheme)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Date:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.date || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Marker Post:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.markerPost || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Incident Type:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.incidentType || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Submitted By:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.submittedBy || "N/A")}</td>
            </tr>
          </table>

          ${reportLink ? `
          <div style="text-align: center; margin: 24px 0;">
            <a href="${reportLink}"
               style="background-color: #00BAA8; color: white; padding: 12px 28px;
                      text-decoration: none; border-radius: 6px; font-weight: bold;
                      font-size: 14px; display: inline-block;">
              View Full Report
            </a>
            <p style="margin-top: 8px; color: #6b7280; font-size: 12px;">
              You may need to log in to view the report.
            </p>
          </div>` : ""}

          <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
            The full incident report is attached as a PDF.
          </p>
        </div>

        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated notification from LENSE by Chellan</p>
        </div>
      </div>
    `;

      try {
        await transporter.sendMail({
          from: SMTP_SENDER,
          to: wideloadRecipients,
          subject: wideloadSubject,
          html: wideloadHtml,
          attachments: [
            {
              filename: pdfFilename,
              content: pdfBuffer,
              contentType: "application/pdf",
            },
          ],
        });
        wideloadEmailsSent = 1;
        console.log(`Wideload report email sent to ${wideloadRecipients.join(", ")} (${scheme})`);
      } catch (err) {
        console.error("Failed to send Wideload report email:", err);
      }
    }

    await admin
      .firestore()
      .collection("emailLogs")
      .add({
        reportType: "incident-alert",
        reportId: reportData.id || null,
        referenceId: reportData.referenceId || null,
        scheme,
        triggers,
        recipients: [
          ...alertRecipients,
          ...(averaEmailsSent > 0 ? averaRecipients : []),
          ...(lenseAssistEmailsSent > 0 ? lenseAssistRecipients : []),
          ...(wideloadEmailsSent > 0 ? wideloadRecipients : []),
        ],
        isUpdate: isUpdate || false,
        sentBy: request.auth.uid,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });

    return {
      success: true,
      message: `Incident alert sent for: ${triggerLabel}`,
      emailsSent: alertEmailsSent + averaEmailsSent + lenseAssistEmailsSent + wideloadEmailsSent,
    };
  },
);

/**
 * Firestore trigger: fires when a new CCTV Faults report is created with
 * blackspotCamera: true, and sends an alert email to the scheme's dedicated
 * blackspot-alert recipients. Unlike sendIncidentAlertNotification (onCall),
 * this is a Firestore trigger — there is no client-side pre-check to keep in
 * sync, so the email cannot silently stop firing due to frontend/backend
 * drift. Only fires on new document creation, not on later edits.
 */
exports.sendCCTVFaultBlackspotAlert = onDocumentCreated(
  { document: "cctvFaultsReports/{reportId}", secrets: [smtpPass] },
  async (event) => {
    const snap = event.data;
    if (!snap) {
      console.error("sendCCTVFaultBlackspotAlert: no document data in event");
      return;
    }

    const reportData = snap.data();

    const reportId = event.params.reportId;
    const scheme = reportData.scheme || "Unknown Scheme";
    const { schemes: schemeDocs, alerts: schemeAlerts } = await loadSchemeAlertData();
    const isBlackspot = reportData.blackspotCamera === true;
    // Normal faults only email when the scheme has "Email every CCTV fault" ticked.
    if (
      !isBlackspot &&
      !sendsAllCctvFaults({ scheme, schemeId: reportData.schemeId, schemes: schemeDocs, alerts: schemeAlerts })
    ) {
      return;
    }
    const recipients = getRecipients({
      kind: "cctvFault",
      scheme,
      schemeId: reportData.schemeId,
      schemes: schemeDocs,
      alerts: schemeAlerts,
      staticRecipients: CCTV_FAULT_ALERT_RECIPIENTS,
    });

    if (recipients.length === 0) {
      console.log(`No blackspot alert recipients configured for scheme: ${scheme}`);
      return;
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: SMTP_USER,
        pass: smtpPass.value(),
      },
    });

    const reportLink = `${BASE_URL}/dashboard/client/reports/cctv-faults/${reportId}`;
    const faultLabel = isBlackspot ? "Blackspot Camera Fault" : "Camera Fault";
    const subject = `ALERT: ${faultLabel} — ${scheme} — ${reportData.referenceId || "New Report"}`;

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #00BAA8; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">CCTV Fault Alert</h1>
          <p style="margin: 5px 0 0 0; font-size: 16px;">${faultLabel} Reported — ${esc(scheme)}</p>
        </div>

        <div style="padding: 20px; background-color: #f9fafb;">
          <h2 style="color: #374151; border-bottom: 2px solid #00BAA8; padding-bottom: 10px;">
            Fault Details
          </h2>

          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Reference ID:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.referenceId || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Scheme:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(scheme)}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Camera:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.camera || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Date:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.date || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Time:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.time || "N/A")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">TSS Informed:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.tssInformed ? "Yes" : "No")}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Submitted By:</td>
              <td style="padding: 8px 0; color: #111827;">${esc(reportData.submittedBy?.name || "N/A")}</td>
            </tr>
          </table>

          <div style="text-align: center; margin: 24px 0;">
            <a href="${reportLink}"
               style="background-color: #00BAA8; color: white; padding: 12px 28px;
                      text-decoration: none; border-radius: 6px; font-weight: bold;
                      font-size: 14px; display: inline-block;">
              View Full Report
            </a>
            <p style="margin-top: 8px; color: #6b7280; font-size: 12px;">
              You may need to log in to view the report.
            </p>
          </div>
        </div>

        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated alert from LENSE by Chellan</p>
        </div>
      </div>
    `;

    const emailPromises = recipients.map((recipient) =>
      transporter
        .sendMail({
          from: SMTP_SENDER,
          to: recipient,
          subject,
          html: htmlContent,
        })
        .then(() => {
          console.log(`Blackspot camera alert sent to ${recipient} (${scheme})`);
        })
        .catch((err) => {
          console.error(`Failed to send blackspot camera alert to ${recipient}:`, err);
        }),
    );

    await Promise.all(emailPromises);

    await admin
      .firestore()
      .collection("emailLogs")
      .add({
        reportType: "cctv-fault-blackspot-alert",
        reportId,
        referenceId: reportData.referenceId || null,
        scheme,
        recipients,
        sentBy: reportData.submittedBy?.userId || null,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });
  },
);

/**
 * Callable function to delete a user from both Authentication and Firestore.
 * Can only be called by authenticated admin users.
 */
exports.deleteUserAccount = onCall(async (request) => {
  if (!request.auth) {
    throw new HttpsError(
      "unauthenticated",
      "User must be authenticated to call this function",
    );
  }

  const { targetUid } = request.data;
  const callerUid = request.auth.uid;

  try {
    const callerDoc = await admin
      .firestore()
      .collection("users")
      .doc(callerUid)
      .get();

    if (!callerDoc.exists || callerDoc.data().role !== "admin") {
      throw new HttpsError("permission-denied", "Only admins can delete users");
    }

    const targetUserDoc = await admin
      .firestore()
      .collection("users")
      .doc(targetUid)
      .get();

    if (!targetUserDoc.exists) {
      throw new HttpsError("not-found", "Target user not found in Firestore");
    }

    const targetUserData = targetUserDoc.data();

    if (targetUserData.role === "admin") {
      throw new HttpsError("permission-denied", "Cannot delete admin users");
    }

    if (targetUid === callerUid) {
      throw new HttpsError("invalid-argument", "Cannot delete yourself");
    }

    await admin
      .firestore()
      .collection("auditLogs")
      .add({
        action: "user_deleted",
        performedBy: callerUid,
        targetUser: targetUid,
        deletedUserData: {
          email: targetUserData.email,
          displayName: targetUserData.displayName,
          role: targetUserData.role,
          company: targetUserData.company,
        },
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });

    try {
      await admin.auth().deleteUser(targetUid);
      console.log(`Successfully deleted auth user: ${targetUid}`);
    } catch (authError) {
      console.error("Error deleting from Auth:", authError);
      if (authError.code !== "auth/user-not-found") {
        throw authError;
      }
    }

    await admin.firestore().collection("users").doc(targetUid).delete();
    console.log(`Successfully deleted user document: ${targetUid}`);

    return {
      success: true,
      message: `User ${targetUserData.displayName} has been completely deleted`,
    };
  } catch (error) {
    console.error("Delete user error:", error);
    if (error instanceof HttpsError) throw error;
    throw new HttpsError("internal", `Failed to delete user: ${error.message}`);
  }
});

//Back up schedule every 6 hours at minute 0
exports.scheduledFirestoreBackup = onSchedule(
  {
    schedule: "0 */6 * * *",
    timezone: "Europe/London",
    region: "europe-west2"
  },
  async () => {
    const projectId = process.env.GCLOUD_PROJECT;
    const now = new Date();
    const timestamp = now.toISOString().slice(0, 13).replace("T", "/"); 
    const outputUri = `gs://${projectId}-firestore-backups/backup-${timestamp}`;

    const tokenRes = await fetch(
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
      { headers: { "Metadata-Flavor": "Google" } }
    );
    const { access_token } = await tokenRes.json();

    const exportRes = await fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default):exportDocuments`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${access_token}`,
        },
        body: JSON.stringify({ outputUriPrefix: outputUri }),
      }
    );

    if (!exportRes.ok) {
      const err = await exportRes.text();
      throw new Error(`Firestore export failed: ${exportRes.status} ${err}`);
    }
    console.log(`Firestore backup successful: ${outputUri}`);
  }
);

// ─── Daily CCTV uptime report (one email per enabled scheme) ───────────────

// A66 predates the admin-managed flag, so it keeps sending until an admin changes it.
// Mirrors the camera list for A66-WJ in src/utils/schemes.js (THIRD_PARTY_SCHEMES).
// Duplicated here (not imported) since functions/ is CommonJS and can't import
// the frontend's ES module — same convention as generateIncidentPDF mirroring
// pdfGenerator.js.
const UPTIME_FALLBACK_SCHEMES = [
  {
    id: "A66-WJ",
    fullName: "A66 - WJ Scheme 1",
    cameras: Array.from({ length: 20 }, (_, i) => `CAM ${i + 1}`),
    recipients: A66_UPTIME_REPORT_RECIPIENT,
  },
];

/**
 * Aggregates a scheme's CCTV fault reports over the trailing 24 hours into
 * per-camera uptime stats, mirroring the math in getCCTVUptimeData
 * (src/services/clientDataService.js) but fixed to a 24h window and using
 * the Admin SDK. Returns fault reference ids per camera so the PDF can mark
 * exactly which fault(s) affected it.
 */
async function computeUptimeReport(scheme) {
  const windowEnd = new Date();
  const windowStart = new Date(windowEnd.getTime() - 24 * 60 * 60 * 1000);
  const windowStartMs = windowStart.getTime();
  const periodMs = windowEnd.getTime() - windowStartMs;

  // No createdAt filter here (unlike the original version) — we need to see
  // faults that started before the window but are still open or just closed,
  // so their down-time can be clipped into the window below. The existing
  // schemeIds+createdAt composite index still covers this ordered query.
  const snap = await admin
    .firestore()
    .collection("cctvFaultsReports")
    .where("schemeIds", "array-contains", scheme.id)
    .orderBy("createdAt", "desc")
    .limit(1000)
    .get();

  const cameraMap = {};
  for (const cam of scheme.cameras) {
    cameraMap[cam] = { outages: 0, totalDownMs: 0, liveFault: false, faultRefs: [] };
  }

  const now = Date.now();
  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    const createdMs = data.createdAt?.toMillis?.();
    if (createdMs === undefined) continue;

    const isLive = data.status === "live";
    const isCompleted = data.status === "completed" && data.completedAt;
    if (!isLive && !isCompleted) continue;

    // A fault fully resolved before the window even started is irrelevant here.
    const faultEndMs = isLive ? now : data.completedAt.toMillis();
    if (faultEndMs < windowStartMs) continue;

    const cam = data.camera || "Unknown";
    if (!cameraMap[cam]) continue; // not one of the scheme's known cameras

    // Clip the down-time contribution to the trailing 24h window, so a fault
    // that started days ago but is still open (or just closed) is counted
    // only for the portion of it that falls inside this report's window.
    const clippedStartMs = Math.max(createdMs, windowStartMs);
    const downMs = Math.max(0, faultEndMs - clippedStartMs);

    if (isLive) cameraMap[cam].liveFault = true;
    if (downMs > 0) cameraMap[cam].totalDownMs += downMs;
    cameraMap[cam].outages += 1;
    if (data.referenceId) cameraMap[cam].faultRefs.push(data.referenceId);
  }

  const cameras = Object.entries(cameraMap).map(([name, stats]) => {
    const downMins = Math.round(stats.totalDownMs / 60000);
    const uptimePct = Math.max(
      0,
      Math.min(100, ((periodMs - stats.totalDownMs) / periodMs) * 100),
    );
    const mttrMins =
      stats.outages > 0 ? Math.round(stats.totalDownMs / stats.outages / 60000) : null;
    return {
      name,
      uptimePct: parseFloat(uptimePct.toFixed(1)),
      downMins,
      outages: stats.outages,
      mttrMins,
      liveFault: stats.liveFault,
      faultRefs: stats.faultRefs,
    };
  });

  // Faulted cameras first (worst first, matching the dashboard's convention),
  // then numerically by camera number.
  cameras.sort((a, b) => {
    const aFaulted = a.faultRefs.length > 0;
    const bFaulted = b.faultRefs.length > 0;
    if (aFaulted !== bFaulted) return aFaulted ? -1 : 1;
    const aNum = parseInt(a.name.replace(/\D/g, ""), 10) || 0;
    const bNum = parseInt(b.name.replace(/\D/g, ""), 10) || 0;
    return aNum - bNum;
  });

  const withMttr = cameras.filter((c) => c.mttrMins !== null);
  const totals = {
    avgUptimePct: cameras.length
      ? parseFloat((cameras.reduce((s, c) => s + c.uptimePct, 0) / cameras.length).toFixed(1))
      : 100,
    totalOutages: cameras.reduce((s, c) => s + c.outages, 0),
    avgMttrMins: withMttr.length
      ? Math.round(withMttr.reduce((s, c) => s + c.mttrMins, 0) / withMttr.length)
      : null,
    liveFaults: cameras.filter((c) => c.liveFault).length,
  };

  return { schemeName: scheme.fullName, windowStart, windowEnd, cameras, totals };
}

/**
 * Generates a PDF buffer for a scheme's daily CCTV uptime report using pdfkit.
 * Visual style mirrors generateIncidentPDF (header/logo, teal section
 * headers, label/value rows) but with a per-camera table instead of
 * incident fields.
 */
function generateUptimeReportPDF(reportData) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      bufferPages: true,
    });
    const buffers = [];
    doc.on("data", (chunk) => buffers.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(buffers)));
    doc.on("error", reject);

    const MM = 2.8346;
    const PW = 595.28;
    const PH = 841.89;
    const M = 20 * MM;
    const CW = PW - M * 2;
    const TEAL = "#00BAA8";

    const now = new Date();
    const genDate = now.toLocaleDateString("en-GB");
    const genTime = now.toLocaleTimeString("en-GB");
    const fmtRange = (d) =>
      `${d.toLocaleDateString("en-GB")} ${d.toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
      })}`;

    let y = 50 * MM;
    doc.on("pageAdded", () => {
      y = 20 * MM;
      doc.y = y;
    });
    const sync = () => {
      doc.y = y;
    };
    const checkBreak = (neededMM = 14) => {
      if (y + neededMM * MM > PH - 15 * MM) {
        doc.addPage();
        y = 20 * MM;
        doc.y = y;
      }
    };

    // ── HEADER ──
    doc.rect(0, 0, PW, 40 * MM).fill("#FFFFFF");
    const logoW = 50 * MM;
    const logoH = 25 * MM;
    const logoX = (PW - logoW) / 2;
    try {
      doc.image(Buffer.from(LOGO_B64, "base64"), logoX, 5 * MM, {
        width: logoW,
        height: logoH,
      });
    } catch {
      // fallback — white space only
    }
    doc
      .fontSize(14)
      .fillColor("#000000")
      .font("Helvetica-Bold")
      .text("LENSE BY CHELLAN", 0, 35 * MM, { align: "center", width: PW, lineBreak: false });

    // ── TITLE BANNER ──
    doc.rect(M, y - 5 * MM, CW, 12 * MM).fill("#F0F0F0");
    doc
      .fontSize(14)
      .fillColor("#000000")
      .font("Helvetica-Bold")
      .text(`${reportData.schemeName} — CCTV Uptime Report`, M + 5 * MM, y + 1 * MM, {
        width: CW,
        lineBreak: false,
      });
    y += 15 * MM;
    sync();

    doc
      .fontSize(10)
      .fillColor("#646464")
      .font("Helvetica")
      .text(
        `Report Window: ${fmtRange(reportData.windowStart)} - ${fmtRange(reportData.windowEnd)}`,
        M,
        y,
        { lineBreak: false },
      );
    y += 6 * MM;
    sync();

    doc
      .fontSize(9)
      .fillColor("#787878")
      .font("Helvetica")
      .text(`Generated: ${genDate} at ${genTime}`, M, y, { lineBreak: false });
    y += 10 * MM;
    sync();

    doc.moveTo(M, y).lineTo(PW - M, y).strokeColor(TEAL).lineWidth(0.5).stroke();
    y += 12 * MM;
    sync();

    // ── HELPERS ──
    const addSectionHeader = (title) => {
      checkBreak(14);
      doc.rect(M, y - 2 * MM, CW, 8 * MM).fill(TEAL);
      doc
        .fontSize(10)
        .fillColor("#FFFFFF")
        .font("Helvetica-Bold")
        .text(title, M + 3 * MM, y + 2 * MM, { width: CW - 6 * MM, lineBreak: false });
      y += 12 * MM;
      sync();
      doc.fillColor("#000000");
    };

    const addField = (label, value) => {
      if (value === undefined || value === null || value === "") return;
      checkBreak(7);
      const rowY = y;
      doc
        .fontSize(10)
        .fillColor("#3C3C3C")
        .font("Helvetica-Bold")
        .text(`${label}:`, M, rowY, { width: 49 * MM, lineBreak: false });
      doc
        .font("Helvetica")
        .fillColor("#000000")
        .text(value.toString(), M + 50 * MM, rowY, { width: CW - 50 * MM });
      y = Math.max(doc.y, rowY + 7 * MM) + 0.5 * MM;
      sync();
    };

    // ── SUMMARY ──
    addSectionHeader("SUMMARY");
    addField("Average Uptime", `${reportData.totals.avgUptimePct}%`);
    addField("Average Downtime", `${(100 - reportData.totals.avgUptimePct).toFixed(1)}%`);
    addField("Total Outages", reportData.totals.totalOutages);
    addField(
      "Average MTTR",
      reportData.totals.avgMttrMins !== null ? `${reportData.totals.avgMttrMins} mins` : "N/A",
    );
    y += 3 * MM;
    sync();

    // ── PER-CAMERA BREAKDOWN ──
    addSectionHeader("PER-CAMERA BREAKDOWN");

    const cols = [
      { label: "Camera", x: 0, width: 65 },
      { label: "Uptime %", x: 65, width: 55 },
      { label: "Downtime", x: 120, width: 65 },
      { label: "Outages", x: 185, width: 50 },
      { label: "MTTR", x: 235, width: 50 },
      { label: "Status", x: 285, width: CW - 285 },
    ];

    const drawTableHeaderRow = () => {
      checkBreak(8);
      doc.fontSize(9).fillColor("#3C3C3C").font("Helvetica-Bold");
      cols.forEach((c) => {
        doc.text(c.label, M + c.x, y, { width: c.width, lineBreak: false });
      });
      y += 7 * MM;
      sync();
      doc
        .moveTo(M, y - 1 * MM)
        .lineTo(PW - M, y - 1 * MM)
        .strokeColor("#C8C8C8")
        .lineWidth(0.3)
        .stroke();
      doc.font("Helvetica").fillColor("#000000");
    };

    drawTableHeaderRow();

    const MAX_SHOWN_REFS = 3;
    reportData.cameras.forEach((cam) => {
      let status = "Online";
      if (cam.faultRefs.length > 0) {
        const shown = cam.faultRefs.slice(0, MAX_SHOWN_REFS).join(", ");
        const extra =
          cam.faultRefs.length > MAX_SHOWN_REFS
            ? `, +${cam.faultRefs.length - MAX_SHOWN_REFS} more`
            : "";
        status = `Fault Reported (Ref: ${shown}${extra})`;
      }

      doc.fontSize(9).font("Helvetica");
      const statusHeightPt = doc.heightOfString(status, { width: cols[5].width });
      const neededMM = Math.max(7, statusHeightPt / MM + 2);

      const pageCountBefore = doc.bufferedPageRange().count;
      checkBreak(neededMM);
      if (doc.bufferedPageRange().count !== pageCountBefore) {
        drawTableHeaderRow();
      }

      const rowY = y;
      doc.fontSize(9).fillColor("#000000");
      doc.text(cam.name, M + cols[0].x, rowY, { width: cols[0].width, lineBreak: false });
      doc.text(`${cam.uptimePct}%`, M + cols[1].x, rowY, { width: cols[1].width, lineBreak: false });
      doc.text(`${cam.downMins}m`, M + cols[2].x, rowY, { width: cols[2].width, lineBreak: false });
      doc.text(String(cam.outages), M + cols[3].x, rowY, { width: cols[3].width, lineBreak: false });
      doc.text(cam.mttrMins !== null ? `${cam.mttrMins}m` : "-", M + cols[4].x, rowY, {
        width: cols[4].width,
        lineBreak: false,
      });
      doc
        .fillColor(cam.faultRefs.length > 0 ? "#B91C1C" : "#15803D")
        .text(status, M + cols[5].x, rowY, { width: cols[5].width });
      doc.fillColor("#000000");

      y = Math.max(doc.y, rowY + 7 * MM) + 0.5 * MM;
      sync();
    });

    // ── FOOTER on every page ──
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    for (let i = 0; i < totalPages; i++) {
      doc.switchToPage(range.start + i);
      doc
        .moveTo(M, PH - 10 * MM)
        .lineTo(PW - M, PH - 10 * MM)
        .strokeColor("#C8C8C8")
        .lineWidth(0.3)
        .stroke();
      doc
        .fontSize(8)
        .fillColor("#808080")
        .font("Helvetica")
        .text(`Generated on ${genDate} at ${genTime}`, M, PH - 7 * MM, {
          width: CW / 2,
          lineBreak: false,
        });
      doc.text(`Page ${i + 1} of ${totalPages}`, M + CW / 2, PH - 7 * MM, {
        align: "right",
        width: CW / 2,
        lineBreak: false,
      });
    }

    doc.end();
  });
}

/**
 * Builds and sends one scheme's daily CCTV uptime report email (PDF attached).
 */
async function sendUptimeReportEmail(scheme, transporter) {
  const reportData = await computeUptimeReport(scheme);
  const pdfBuffer = await generateUptimeReportPDF(reportData);

  const dateStr = reportData.windowEnd.toISOString().slice(0, 10);
  const pdfFilename = `${scheme.id.toLowerCase()}-cctv-uptime-report-${dateStr}.pdf`;

  const emailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <div style="background-color: #00BAA8; color: white; padding: 20px; text-align: center;">
        <h1 style="margin: 0;">${scheme.fullName} CCTV Uptime Report</h1>
        <p style="margin: 5px 0 0 0; font-size: 14px;">Last 24 hours</p>
      </div>
      <div style="padding: 20px; background-color: #f9fafb;">
        <table style="width: 100%; border-collapse: collapse;">
          <tr>
            <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Average Uptime:</td>
            <td style="padding: 8px 0; color: #111827;">${reportData.totals.avgUptimePct}%</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Total Outages:</td>
            <td style="padding: 8px 0; color: #111827;">${reportData.totals.totalOutages}</td>
          </tr>
          <tr>
            <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Live Faults:</td>
            <td style="padding: 8px 0; color: #111827;">${reportData.totals.liveFaults}</td>
          </tr>
        </table>
        <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
          Full per-camera breakdown is attached as a PDF.
        </p>
      </div>
      <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
        <p style="margin: 0;">This is an automated notification from LENSE by Chellan</p>
      </div>
    </div>
  `;

  await transporter.sendMail({
    from: SMTP_SENDER,
    to: scheme.recipients,
    subject: `${scheme.fullName} CCTV Uptime Report - ${dateStr}`,
    html: emailHtml,
    attachments: [
      {
        filename: pdfFilename,
        content: pdfBuffer,
        contentType: "application/pdf",
      },
    ],
  });

  console.log(`Daily CCTV uptime report sent for ${scheme.id} (${dateStr})`);
  return reportData;
}

exports.sendDailyCCTVUptimeReports = onSchedule(
  {
    schedule: "0 8 * * *",
    timezone: "Europe/London",
    region: "europe-west2",
    secrets: [smtpPass],
    memory: "512MiB",
  },
  async () => {
    const { schemes, alerts } = await loadSchemeAlertData();
    const targets = getUptimeSchemes({ schemes, alerts, fallbacks: UPTIME_FALLBACK_SCHEMES });
    if (targets.length === 0) {
      console.log("No schemes are set up for the daily CCTV uptime report");
      return;
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user: SMTP_USER, pass: smtpPass.value() },
    });
    // One scheme failing must not stop the others.
    for (const scheme of targets) {
      try {
        await sendUptimeReportEmail(scheme, transporter);
      } catch (error) {
        console.error(`Daily CCTV uptime report failed for ${scheme.id}:`, error);
      }
    }
  },
);

// ─── Rota: holiday allowance reset reminder ───

// One holiday year, in days. Mirrors getStaffDueForHolidayReset in
// src/utils/rota.js — duplicated rather than shared since that file is an
// ESM frontend module and this is a CommonJS Cloud Function (same split as
// this file's PDF generators mirroring the frontend's jsPDF version).
const HOLIDAY_RESET_CYCLE_DAYS = 365;
const MS_PER_DAY_RESET = 24 * 60 * 60 * 1000;

function getStaffDueForHolidayResetBackend(staff, today = new Date()) {
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return staff
    .filter((p) => p.holidayAllowanceStartDate)
    .map((p) => {
      const [y, m, d] = p.holidayAllowanceStartDate.split("-").map(Number);
      const start = new Date(y, m - 1, d);
      const nextReset = new Date(start.getTime() + HOLIDAY_RESET_CYCLE_DAYS * MS_PER_DAY_RESET);
      const daysUntil = Math.round((nextReset.getTime() - todayStart.getTime()) / MS_PER_DAY_RESET);
      return {
        id: p.id,
        name: p.name,
        nextResetDate: nextReset.toISOString().slice(0, 10),
        daysUntil,
      };
    })
    .filter((r) => r.daysUntil <= 7)
    .sort((a, b) => a.daysUntil - b.daysUntil);
}

/**
 * Emails the admin when a staff member's holiday allowance is exactly 7 days
 * from resetting (Since date + 1 year) — the same threshold the in-app
 * banner uses (see getStaffDueForHolidayReset in src/utils/rota.js), so
 * there's only one "7 days" rule to keep in sync, not two. Fires once, on
 * the exact 7-day mark, rather than every day the staff member is inside
 * that window — this function runs daily, so a >=0-days-until-7 filter
 * would otherwise resend the same warning up to 8 times per person.
 */
async function sendHolidayResetReminderEmail() {
  const db = admin.firestore();
  const snapshot = await db.collection("rotaStaff").get();
  const staff = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

  const dueToday = getStaffDueForHolidayResetBackend(staff).filter((r) => r.daysUntil === 7);
  if (dueToday.length === 0) {
    console.log("Holiday reset reminder: no staff hit the 7-day mark today.");
    return;
  }

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: SMTP_USER,
      pass: smtpPass.value(),
    },
  });

  const rows = dueToday.map((r) => `<li>${r.name} — resets on ${r.nextResetDate}</li>`).join("");

  await transporter.sendMail({
    from: SMTP_SENDER,
    to: HOLIDAY_RESET_ALERT_RECIPIENT,
    subject: `Holiday allowance reset in 7 days — ${dueToday.map((r) => r.name).join(", ")}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background-color: #f59e0b; color: white; padding: 20px; text-align: center;">
          <h1 style="margin: 0;">Holiday Allowance Reset Reminder</h1>
        </div>
        <div style="padding: 20px; background-color: #f9fafb;">
          <p style="color: #374151;">The following staff member(s) will have their holiday hours allowance reset in 7 days:</p>
          <ul style="color: #111827;">${rows}</ul>
          <p style="margin-top: 20px; color: #6b7280; font-size: 13px;">
            Manage this in the Rota &rsaquo; Team tab.
          </p>
        </div>
        <div style="background-color: #374151; color: white; padding: 15px; text-align: center; font-size: 12px;">
          <p style="margin: 0;">This is an automated notification from LENSE by Chellan</p>
        </div>
      </div>
    `,
  });

  console.log(`Holiday reset reminder sent for: ${dueToday.map((r) => r.name).join(", ")}`);
}

exports.sendHolidayResetReminder = onSchedule(
  {
    schedule: "0 8 * * *",
    timezone: "Europe/London",
    region: "europe-west2",
    secrets: [smtpPass],
  },
  async () => {
    await sendHolidayResetReminderEmail();
  },
);

// ─── One-time backfill: set isPureIncident on all existing incidentReports ───
// Trigger once via: https://<region>-<project>.cloudfunctions.net/backfillPureIncident
// Protected by a secret key — pass ?key=YOUR_SECRET in the URL.
// DELETE or disable this function after running it successfully.
// exports.backfillPureIncident = onRequest(async (req, res) => {
//   const SECRET = "backfill-pure-2024"; // change this to anything you want
//   if (req.query.key !== SECRET) {
//     res.status(401).send("Unauthorized — pass ?key=YOUR_SECRET in the URL");
//     return;
//   }

//   const db = admin.firestore();
//   const snapshot = await db.collection("incidentReports").get();

//   if (snapshot.empty) {
//     res.status(200).json({ message: "No incidents found.", updated: 0 });
//     return;
//   }

//   let updated = 0;
//   let skipped = 0;
//   const BATCH_SIZE = 500; // Firestore max per batch

//   // Split all docs into chunks of 500
//   const docs = snapshot.docs;
//   for (let i = 0; i < docs.length; i += BATCH_SIZE) {
//     const chunk = docs.slice(i, i + BATCH_SIZE);
//     const batch = db.batch();

//     chunk.forEach((doc) => {
//       const d = doc.data();
//       const isPureIncident =
//         d.incidentType !== "Free Recovery" &&
//         d.incidentType !== "Drive Off" &&
//         d.incursion !== "YES" &&
//         !d.propertyDamage;

//       // Only write if the field is missing or wrong — avoids unnecessary writes
//       if (d.isPureIncident !== isPureIncident) {
//         batch.update(doc.ref, { isPureIncident });
//         updated++;
//       } else {
//         skipped++;
//       }
//     });

//     await batch.commit();
//     console.log(`Committed batch ${Math.floor(i / BATCH_SIZE) + 1} — ${updated} updated so far`);
//   }

//   res.status(200).json({
//     message: "Backfill complete.",
//     total: docs.length,
//     updated,
//     skipped,
//   });
// });
