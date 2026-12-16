import { Document, Page, Text, View, Image, StyleSheet } from "@react-pdf/renderer";
import { SCH_BRAND, DEFAULT_SIGNATURE } from "./invoice-doc";
import { registerPdfFonts, T, PAGE_X, fmtDate } from "./pdf-theme";
import { pdfMoney, type ProposalPdfDoc } from "./proposal-doc";

// Proposal or quotation (Client Acquisition, Phase 6), in the same system as the invoice
// and receipt: Sora titles, Inter text, navy with restrained orange, hairlines, square
// corners. The group mark and the business's full name head the page (R10). A draft is
// marked "Draft, not for sending" on every page and carries no signature.
registerPdfFonts();

const styles = StyleSheet.create({
  page: { fontFamily: "Inter", fontSize: 9.5, color: T.ink, backgroundColor: T.white, paddingTop: 51, paddingBottom: 72, paddingHorizontal: PAGE_X },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  brandRow: { flexDirection: "row", alignItems: "center" },
  logo: { width: 20, height: 20, objectFit: "contain", marginRight: 10 },
  brandName: { fontFamily: "Sora", fontWeight: 600, fontSize: 12, color: T.navy },
  contact: { marginTop: 10, fontSize: 8, lineHeight: 1.7, color: T.muted },
  docBlock: { alignItems: "flex-end" },
  docTitle: { fontFamily: "Sora", fontWeight: 600, fontSize: 30, lineHeight: 1, color: T.navy, letterSpacing: -0.8 },
  docNo: { marginTop: 8, fontSize: 9, color: T.muted },
  docNoValue: { fontWeight: 600, color: T.ink },
  draftBanner: { marginTop: 10, paddingVertical: 4, paddingHorizontal: 8, borderWidth: 1, borderColor: T.orange, color: T.orange, fontSize: 8, fontWeight: 600, letterSpacing: 1, textTransform: "uppercase" },

  label: { fontSize: 7, fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", color: T.muted },
  meta: { flexDirection: "row", marginTop: 30 },
  metaCell: { paddingRight: 12 },
  metaCellNext: { paddingLeft: 12 },
  metaValue: { marginTop: 5, fontWeight: 600, color: T.ink },
  metaSub: { lineHeight: 1.45, fontSize: 8.5, color: T.muted },

  docName: { marginTop: 28, fontFamily: "Sora", fontWeight: 600, fontSize: 15, color: T.navy },
  section: { marginTop: 16 },
  sectionHead: { fontSize: 7, fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", color: T.muted, marginBottom: 5 },
  para: { lineHeight: 1.55, fontSize: 9.5, color: T.ink },

  tableHead: { flexDirection: "row", marginTop: 26, paddingBottom: 7, borderBottomWidth: 0.75, borderBottomColor: T.navy },
  th: { fontSize: 7, fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", color: T.muted },
  groupHead: { marginTop: 10, paddingBottom: 4, fontWeight: 600, color: T.navy },
  tr: { flexDirection: "row", paddingVertical: 8, borderBottomWidth: 0.75, borderBottomColor: T.line },
  cDesc: { flex: 3, paddingRight: 10 },
  cQty: { flex: 0.9, paddingRight: 10, textAlign: "right" },
  cPrice: { flex: 1.3, paddingRight: 10, textAlign: "right" },
  cAmount: { flex: 1.3, textAlign: "right" },
  td: { fontSize: 9.5, lineHeight: 1.45, color: T.ink },
  tdSub: { lineHeight: 1.45, fontSize: 8.5, color: T.muted },
  tdAmount: { fontWeight: 600, color: T.ink },
  groupTotal: { flexDirection: "row", justifyContent: "flex-end", paddingVertical: 5 },

  totals: { marginTop: 14, marginLeft: "auto", width: "48%" },
  totalLine: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4 },
  totalLabel: { color: T.muted },
  totalValue: { color: T.ink },
  grand: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 8, paddingTop: 10, borderTopWidth: 1.5, borderTopColor: T.navy },
  grandLabel: { fontSize: 7, fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", color: T.navy },
  grandValue: { fontFamily: "Sora", fontWeight: 600, fontSize: 17, color: T.navy, letterSpacing: -0.3 },

  lower: { flexDirection: "row", marginTop: 32, borderTopWidth: 0.75, borderTopColor: T.line },
  lowerCell: { flex: 1, paddingTop: 12, paddingRight: 14 },
  lowerCellNext: { paddingLeft: 14, borderLeftWidth: 0.75, borderLeftColor: T.line },
  signImage: { width: 110, height: 36, objectFit: "contain", marginTop: 8, marginBottom: 2 },
  signLine: { borderTopWidth: 0.75, borderTopColor: T.ink, paddingTop: 5, marginTop: 44 },
  signName: { fontWeight: 600, color: T.ink },
  signSub: { fontSize: 8, color: T.muted },

  footer: { position: "absolute", bottom: 26, left: PAGE_X, right: PAGE_X, paddingTop: 9, borderTopWidth: 0.75, borderTopColor: T.line, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  footLeft: { flexDirection: "row", alignItems: "center" },
  footBar: { width: 14, height: 2.5, backgroundColor: T.orange, marginRight: 8 },
  footBrand: { fontSize: 7.5, fontWeight: 600, color: T.navy, marginRight: 6 },
  footText: { fontSize: 7.5, color: T.muted },
});

const paragraphs = (body: string) => body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

export default function ProposalPDF({ doc, logoSrc, signatureSrc }: { doc: ProposalPdfDoc; logoSrc?: string; signatureSrc?: string }) {
  const money = (v: number) => pdfMoney(v, doc.currency);
  const qty = (q: number, unit: string | null) => `${Number.isInteger(q) ? q : q.toFixed(2)}${unit ? ` ${unit}` : ""}`;
  const showGroupTotals = doc.groups.length > 1;
  return (
    <Document title={`${doc.title} ${doc.reference} ${doc.revision}`} author={doc.businessName}>
      <Page size="A4" style={styles.page} wrap>
        <View style={styles.header} wrap={false}>
          <View>
            <View style={styles.brandRow}>
              {logoSrc && <Image style={styles.logo} src={logoSrc} />}
              <Text style={styles.brandName}>{doc.businessName}</Text>
            </View>
            <View style={styles.contact}>
              <Text>{SCH_BRAND.phone}</Text>
              <Text>{SCH_BRAND.email}</Text>
              <Text>{SCH_BRAND.website}</Text>
            </View>
          </View>
          <View style={styles.docBlock}>
            <Text style={styles.docTitle}>{doc.title}</Text>
            <Text style={styles.docNo}>No. <Text style={styles.docNoValue}>{doc.reference} · {doc.revision}</Text></Text>
            {doc.draft && <Text style={styles.draftBanner}>Draft, not for sending</Text>}
          </View>
        </View>

        <View style={styles.meta} wrap={false}>
          <View style={[styles.metaCell, { flex: 1.8 }]}>
            <Text style={styles.label}>Prepared for</Text>
            <Text style={styles.metaValue}>{doc.addressee.organisation ?? "—"}</Text>
            {doc.addressee.contact && <Text style={styles.metaSub}>Attn: {doc.addressee.contact}</Text>}
            {doc.addressee.contactSub && <Text style={styles.metaSub}>{doc.addressee.contactSub}</Text>}
          </View>
          <View style={[styles.metaCell, styles.metaCellNext, { flex: 1 }]}>
            <Text style={styles.label}>Date</Text>
            <Text style={styles.metaValue}>{fmtDate(doc.issueDate)}</Text>
          </View>
          <View style={[styles.metaCell, styles.metaCellNext, { flex: 1, paddingRight: 0 }]}>
            <Text style={styles.label}>Valid until</Text>
            <Text style={styles.metaValue}>{fmtDate(doc.validUntil)}</Text>
          </View>
        </View>

        <Text style={styles.docName}>{doc.documentTitle}</Text>
        {doc.sections.map((s) => (
          <View key={s.heading} style={styles.section}>
            <Text style={styles.sectionHead}>{s.heading}</Text>
            {paragraphs(s.body).map((p, i) => <Text key={i} style={[styles.para, i ? { marginTop: 5 } : {}]}>{p}</Text>)}
          </View>
        ))}

        <View style={styles.tableHead} wrap={false}>
          <Text style={[styles.cDesc, styles.th]}>Description</Text>
          <Text style={[styles.cQty, styles.th]}>Qty</Text>
          <Text style={[styles.cPrice, styles.th]}>Unit price</Text>
          <Text style={[styles.cAmount, styles.th]}>Amount</Text>
        </View>
        {doc.groups.map((g, gi) => (
          <View key={gi}>
            {g.section && <Text style={styles.groupHead}>{g.section}</Text>}
            {g.lines.map((l, i) => (
              <View key={i} style={styles.tr} wrap={false}>
                <View style={styles.cDesc}>
                  <Text style={styles.td}>{l.description}</Text>
                  {l.detail && <Text style={styles.tdSub}>{l.detail}</Text>}
                </View>
                <Text style={[styles.cQty, styles.td]}>{qty(l.quantity, l.unit)}</Text>
                <Text style={[styles.cPrice, styles.td]}>{money(l.unitPrice)}</Text>
                <Text style={[styles.cAmount, styles.tdAmount]}>{money(l.amount)}</Text>
              </View>
            ))}
            {showGroupTotals && g.section && (
              <View style={styles.groupTotal}><Text style={styles.tdSub}>{g.section} subtotal: {money(g.subtotal)}</Text></View>
            )}
          </View>
        ))}

        <View style={styles.totals} wrap={false}>
          <View style={styles.totalLine}><Text style={styles.totalLabel}>Subtotal</Text><Text style={styles.totalValue}>{money(doc.totals.subtotal)}</Text></View>
          {doc.discounts.map((d, i) => (
            <View key={i} style={styles.totalLine}><Text style={styles.totalLabel}>{d.description}</Text><Text style={styles.totalValue}>−{money(Math.abs(d.amount))}</Text></View>
          ))}
          {doc.totals.taxLabel && (
            <View style={styles.totalLine}><Text style={styles.totalLabel}>{doc.totals.taxLabel}</Text><Text style={styles.totalValue}>{money(doc.totals.tax)}</Text></View>
          )}
          <View style={styles.grand}><Text style={styles.grandLabel}>Total</Text><Text style={styles.grandValue}>{money(doc.totals.total)}</Text></View>
        </View>

        <View style={styles.lower} wrap={false}>
          <View style={styles.lowerCell}>
            <Text style={styles.label}>Payment terms</Text>
            {(doc.paymentTerms ? paragraphs(doc.paymentTerms) : ["To be agreed."]).map((p, i) => <Text key={i} style={[styles.para, { marginTop: 6 }]}>{p}</Text>)}
            <Text style={[styles.para, { marginTop: 10, color: T.muted, fontSize: 8.5 }]}>
              Prices are valid until {fmtDate(doc.validUntil)}. {doc.totals.taxLabel ? "" : "No tax is included."}
            </Text>
          </View>
          <View style={[styles.lowerCell, styles.lowerCellNext]}>
            <Text style={styles.label}>For {doc.businessName}</Text>
            {!doc.draft && signatureSrc ? <Image style={styles.signImage} src={signatureSrc} /> : <View style={{ height: 46 }} />}
            <View style={[styles.signLine, { marginTop: 0 }]}>
              <Text style={styles.signName}>{doc.draft ? "Not signed: draft" : DEFAULT_SIGNATURE.name}</Text>
              <Text style={styles.signSub}>{DEFAULT_SIGNATURE.title}</Text>
            </View>
            <Text style={[styles.label, { marginTop: 18 }]}>Accepted by the client</Text>
            <View style={styles.signLine}>
              <Text style={styles.signSub}>Name, title, signature and date</Text>
            </View>
          </View>
        </View>

        <View style={styles.footer} fixed>
          <View style={styles.footLeft}>
            <View style={styles.footBar} />
            <Text style={styles.footBrand}>{doc.businessName}</Text>
            <Text style={styles.footText}>{doc.reference} · {doc.revision}{doc.draft ? " · Draft, not for sending" : ""}</Text>
          </View>
          <Text style={styles.footText} render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}
