/**
 * Assinatura eletrônica do pedido pela empresa.
 *
 * Usa o mesmo selo da área "Assinatura" do admin do site
 * (www.espetosecia.com.br/admin/assinatura): "ASSINADO DIGITALMENTE", nome,
 * CNPJ, endereço, data e um código de verificação tirado do hash SHA-256 do
 * PDF original. O PDF assinado fica no mesmo lugar (bucket signed-documents e
 * tabela signed_documents), então aparece também no histórico do admin.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';

export type Assinante = { name: string; document: string; company: string };

/** Mesma chave e mesmo padrão do admin do site: os dois mostram o mesmo assinante. */
export const ASSINANTE_KEY = 'assinatura_signer_v1';
export const ASSINANTE_PADRAO: Assinante = {
  name: 'MNF Churrasqueiras Rotativas',
  document: '57.550.142/0001-40',
  company: 'AV SIRIUS, 840 - Cruzeiro - Caxias do Sul/RS',
};

export function carregarAssinante(): Assinante {
  try {
    const raw = localStorage.getItem(ASSINANTE_KEY);
    return raw ? { ...ASSINANTE_PADRAO, ...JSON.parse(raw) } : ASSINANTE_PADRAO;
  } catch {
    return ASSINANTE_PADRAO;
  }
}

export function guardarAssinante(a: Assinante) {
  try { localStorage.setItem(ASSINANTE_KEY, JSON.stringify(a)); } catch { /* navegação privada */ }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Ex.: "3F9A-01BC-77D2" — o mesmo formato do admin. */
export function codigoVerificacao(hex: string): string {
  return (hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12)).toUpperCase();
}

/**
 * Onde o selo entra, em frações da página (0 a 1), medidas a partir do canto
 * de cima à esquerda: x e y são o canto de cima do selo, largura é a largura.
 */
export type Posicao = { xRatio: number; yRatio: number; widthRatio: number };

/** Altura do selo em relação à largura (a mesma do admin). */
export const PROPORCAO_SELO = 0.32;

/**
 * Cabe na largura do selo: diminui a letra até `minimo` e, se ainda não couber,
 * corta com reticências. Antes o endereço era cortado em 42 letras e saía
 * "…Caxias do Sul/" sem o "RS".
 */
/** Cores do selo: no PDF (pdf-lib) e na prévia da tela (CSS). */
export const CORES_SELO = { ouro: '#c5a572', escuro: '#0f0f0f', cinza: '#595959' } as const;
type CorDoSelo = keyof typeof CORES_SELO;
const CORES_PDF: Record<CorDoSelo, ReturnType<typeof rgb>> = {
  ouro: rgb(0.773, 0.647, 0.447),
  escuro: rgb(0.06, 0.06, 0.06),
  cinza: rgb(0.35, 0.35, 0.35),
};

export interface LinhaDoSelo {
  texto: string;
  /** Tamanho da letra, em pontos do PDF. */
  tamanho: number;
  /** Distância até a próxima linha, em pontos do PDF. */
  altura: number;
  negrito: boolean;
  cor: CorDoSelo;
}

/**
 * As linhas do selo, de cima para baixo. A mesma lista desenha o selo no PDF e
 * a prévia na tela, para a prévia mostrar exatamente o que vai sair.
 */
export function linhasDoSelo(assinante: Assinante, data: string, codigo: string): LinhaDoSelo[] {
  return [
    { texto: 'ASSINADO DIGITALMENTE', tamanho: 6.5, altura: 10, negrito: true, cor: 'ouro' },
    { texto: assinante.name, tamanho: 9, altura: 9, negrito: true, cor: 'escuro' },
    { texto: `CNPJ/CPF: ${assinante.document}`, tamanho: 7, altura: 8, negrito: false, cor: 'escuro' },
    ...(assinante.company ? [{ texto: assinante.company, tamanho: 6.5, altura: 7.5, negrito: false, cor: 'cinza' } as LinhaDoSelo] : []),
    { texto: `Data: ${data}`, tamanho: 6.5, altura: 7.5, negrito: false, cor: 'cinza' },
    { texto: `Verificação: ${codigo}`, tamanho: 6.5, altura: 7.5, negrito: true, cor: 'ouro' },
  ];
}

/** Data e hora do selo, no horário de Brasília. */
export function dataDoSelo(quando: Date): string {
  return quando.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });
}

export function caberNaLargura(texto: string, font: PDFFont, tamanho: number, largura: number, minimo = 5): { texto: string; tamanho: number } {
  let t = tamanho;
  while (t > minimo && font.widthOfTextAtSize(texto, t) > largura) t -= 0.25;
  if (font.widthOfTextAtSize(texto, t) <= largura) return { texto, tamanho: t };
  let cortado = texto;
  while (cortado.length > 1 && font.widthOfTextAtSize(cortado + '…', t) > largura) cortado = cortado.slice(0, -1);
  return { texto: cortado.trimEnd() + '…', tamanho: t };
}

export type ResultadoAssinatura = {
  bytes: Uint8Array;
  verificationCode: string;
  originalHash: string;
  signedHash: string;
  pageCount: number;
};

export async function assinarPdf(
  original: Uint8Array,
  assinante: Assinante,
  posicao: Posicao,
  quando: Date = new Date(),
  /** Nome do documento: aparece no visualizador e é o nome sugerido ao salvar. */
  titulo?: string,
): Promise<ResultadoAssinatura> {
  const originalHash = await sha256Hex(original);
  const verificationCode = codigoVerificacao(originalHash);

  const pdf = await PDFDocument.load(original.slice(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  if (titulo) pdf.setTitle(titulo, { showInWindowTitleBar: true });
  const pages = pdf.getPages();
  const page = pages[pages.length - 1];
  const { width: pw, height: ph } = page.getSize();

  const w = pw * posicao.widthRatio;
  const h = w * PROPORCAO_SELO;
  const x = Math.min(Math.max(pw * posicao.xRatio, 0), pw - w);
  // pdf-lib conta a altura de baixo para cima; a posição vem de cima para baixo.
  const y = Math.min(Math.max(ph - ph * posicao.yRatio - h, 0), ph - h);

  const gold = CORES_PDF.ouro;
  const bg = rgb(0.98, 0.98, 0.96);
  const data = dataDoSelo(quando);

  page.drawRectangle({ x, y, width: w, height: h, color: bg, borderColor: gold, borderWidth: 0.8 });
  page.drawRectangle({ x, y, width: 3, height: h, color: gold });

  const innerX = x + 8;
  const largura = w - 12;
  const linhas = linhasDoSelo(assinante, data, verificationCode);
  // O bloco de texto fica no meio da altura do selo (mesma folga em cima e embaixo).
  const topoDasLetras = linhas[0].tamanho * 0.72;
  const fundoDasLetras = linhas[linhas.length - 1].tamanho * 0.21;
  const alturaDoTexto = topoDasLetras + linhas.slice(0, -1).reduce((t, l) => t + l.altura, 0) + fundoDasLetras;
  let cy = y + h - (h - alturaDoTexto) / 2 - topoDasLetras;
  for (const l of linhas) {
    const fonte = l.negrito ? fontBold : font;
    const f = caberNaLargura(l.texto, fonte, l.tamanho, largura);
    page.drawText(f.texto, { x: innerX, y: cy, size: f.tamanho, font: fonte, color: CORES_PDF[l.cor] });
    cy -= l.altura;
  }

  const bytes = await pdf.save();
  return { bytes, verificationCode, originalHash, signedHash: await sha256Hex(bytes), pageCount: pages.length };
}
