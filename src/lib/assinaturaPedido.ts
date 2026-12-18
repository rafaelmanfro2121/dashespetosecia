/**
 * Assinatura eletrônica do pedido pela empresa.
 *
 * Usa o mesmo selo da área "Assinatura" do admin do site
 * (www.espetosecia.com.br/admin/assinatura): "ASSINADO DIGITALMENTE", nome,
 * CNPJ, endereço, data e um código de verificação tirado do hash SHA-256 do
 * PDF original. O PDF assinado fica no mesmo lugar (bucket signed-documents e
 * tabela signed_documents), então aparece também no histórico do admin.
 */
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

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
): Promise<ResultadoAssinatura> {
  const originalHash = await sha256Hex(original);
  const verificationCode = codigoVerificacao(originalHash);

  const pdf = await PDFDocument.load(original.slice(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const page = pages[pages.length - 1];
  const { width: pw, height: ph } = page.getSize();

  const w = pw * posicao.widthRatio;
  const h = w * PROPORCAO_SELO;
  const x = Math.min(Math.max(pw * posicao.xRatio, 0), pw - w);
  // pdf-lib conta a altura de baixo para cima; a posição vem de cima para baixo.
  const y = Math.min(Math.max(ph - ph * posicao.yRatio - h, 0), ph - h);

  const gold = rgb(0.773, 0.647, 0.447);
  const dark = rgb(0.06, 0.06, 0.06);
  const bg = rgb(0.98, 0.98, 0.96);
  const muted = rgb(0.35, 0.35, 0.35);
  const data = quando.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

  page.drawRectangle({ x, y, width: w, height: h, color: bg, borderColor: gold, borderWidth: 0.8 });
  page.drawRectangle({ x, y, width: 3, height: h, color: gold });

  const innerX = x + 8;
  let cy = y + h - 12;
  page.drawText('ASSINADO DIGITALMENTE', { x: innerX, y: cy, size: 6.5, font: fontBold, color: gold });
  cy -= 10;
  page.drawText(assinante.name, { x: innerX, y: cy, size: 9, font: fontBold, color: dark });
  cy -= 9;
  page.drawText(`CNPJ/CPF: ${assinante.document}`, { x: innerX, y: cy, size: 7, font, color: dark });
  cy -= 8;
  if (assinante.company) {
    page.drawText(assinante.company.slice(0, 42), { x: innerX, y: cy, size: 6.5, font, color: muted });
    cy -= 7.5;
  }
  page.drawText(`Data: ${data}`, { x: innerX, y: cy, size: 6.5, font, color: muted });
  cy -= 7.5;
  page.drawText(`Verificação: ${verificationCode}`, { x: innerX, y: cy, size: 6.5, font: fontBold, color: gold });

  const bytes = await pdf.save();
  return { bytes, verificationCode, originalHash, signedHash: await sha256Hex(bytes), pageCount: pages.length };
}

/** Só dígitos, com o 55 do Brasil quando faltar. Vazio se não der para usar. */
export function whatsappDoCliente(telefone: string): string {
  const d = (telefone || '').replace(/\D/g, '');
  if (d.length < 10) return '';
  return d.startsWith('55') && d.length >= 12 ? d : `55${d}`;
}

export function mensagemPedidoAssinado(args: { cliente: string; numero: string; link: string; codigo: string }): string {
  const primeiroNome = (args.cliente || '').trim().split(/\s+/)[0] || '';
  return [
    `Olá${primeiroNome ? `, ${primeiroNome}` : ''}! Aqui é da Espetos e Cia.`,
    `Segue o seu pedido${args.numero ? ` nº ${args.numero}` : ''}, assinado eletronicamente pela empresa:`,
    args.link,
    `Código de verificação: ${args.codigo}`,
    'Qualquer dúvida, é só responder por aqui.',
  ].join('\n');
}
