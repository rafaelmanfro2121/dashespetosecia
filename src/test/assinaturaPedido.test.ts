import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  ASSINANTE_PADRAO, assinarPdf, caberNaLargura, codigoVerificacao, dataDoSelo, linhasDoSelo, sha256Hex,
} from '@/lib/assinaturaPedido';

const pdfDeTeste = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595.28, 841.89]); // A4 em pontos, como o jsPDF gera
  return new Uint8Array(await doc.save({ useObjectStreams: false }));
};

describe('assinatura eletrônica do pedido', () => {
  it('código de verificação no formato do admin (vem do hash do PDF original)', async () => {
    const original = await pdfDeTeste();
    const hex = await sha256Hex(original);
    expect(codigoVerificacao(hex)).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    const r = await assinarPdf(original, ASSINANTE_PADRAO, { xRatio: 0.1, yRatio: 0.8, widthRatio: 0.36 });
    expect(r.verificationCode).toBe(codigoVerificacao(hex));
    expect(r.originalHash).toBe(hex);
  });

  it('gera um PDF válido, maior que o original e com o mesmo número de páginas', async () => {
    const original = await pdfDeTeste();
    const r = await assinarPdf(original, ASSINANTE_PADRAO, { xRatio: 0.1, yRatio: 0.8, widthRatio: 0.36 });
    const lido = await PDFDocument.load(r.bytes);
    expect(lido.getPageCount()).toBe(1);
    expect(r.pageCount).toBe(1);
    expect(r.bytes.byteLength).toBeGreaterThan(original.byteLength);
    expect(r.signedHash).not.toBe(r.originalHash);
  });

  it('selo fora da página é puxado para dentro (pedido mais comprido que uma folha A4)', async () => {
    const original = await pdfDeTeste();
    await expect(assinarPdf(original, ASSINANTE_PADRAO, { xRatio: 0.9, yRatio: 1.4, widthRatio: 0.36 })).resolves.toBeTruthy();
  });

  it('endereço do selo sai inteiro (antes cortava em 42 letras: "…Caxias do Sul/")', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const largura = 595.28 * 0.36 - 12; // largura útil do selo no pedido
    const r = caberNaLargura(ASSINANTE_PADRAO.company, font, 6.5, largura);
    expect(r.texto).toBe('AV SIRIUS, 840 - Cruzeiro - Caxias do Sul/RS');
    expect(font.widthOfTextAtSize(r.texto, r.tamanho)).toBeLessThanOrEqual(largura);
  });

  it('texto que não cabe nem com letra mínima ganha reticências e fica dentro do selo', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const r = caberNaLargura('Um nome de empresa muito, muito, muito comprido mesmo para o selo', font, 9, 80);
    expect(r.texto.endsWith('…')).toBe(true);
    expect(r.tamanho).toBe(5);
    expect(font.widthOfTextAtSize(r.texto, r.tamanho)).toBeLessThanOrEqual(80);
  });

  it('a prévia e o PDF usam as mesmas linhas do selo, na ordem do papel', () => {
    const linhas = linhasDoSelo(ASSINANTE_PADRAO, '18/12/2026, 15:20', '48A2-FAED-C8F1').map(l => l.texto);
    expect(linhas).toEqual([
      'ASSINADO DIGITALMENTE',
      'MNF Churrasqueiras Rotativas',
      'CNPJ/CPF: 57.550.142/0001-40',
      'AV SIRIUS, 840 - Cruzeiro - Caxias do Sul/RS',
      'Data: 18/12/2026, 15:20',
      'Verificação: 48A2-FAED-C8F1',
    ]);
    const semEndereco = linhasDoSelo({ ...ASSINANTE_PADRAO, company: '' }, 'x', 'y');
    expect(semEndereco).toHaveLength(5);
  });

  it('data do selo sai no horário de Brasília', () => {
    expect(dataDoSelo(new Date('2026-12-18T18:20:00Z'))).toBe('18/12/2026, 15:20');
  });
});
