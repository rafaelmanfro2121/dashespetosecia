import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  ASSINANTE_PADRAO, assinarPdf, codigoVerificacao, mensagemPedidoAssinado, sha256Hex, whatsappDoCliente,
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

  it('telefone do cliente vira número de WhatsApp com 55', () => {
    expect(whatsappDoCliente('(54) 99999-0000')).toBe('5554999990000');
    expect(whatsappDoCliente('55 54 99999-0000')).toBe('5554999990000');
    expect(whatsappDoCliente('')).toBe('');
    expect(whatsappDoCliente('123')).toBe('');
  });

  it('mensagem para o cliente tem nome, número do pedido, link e código', () => {
    const m = mensagemPedidoAssinado({ cliente: 'Gabriel Barberio', numero: '00123', link: 'https://exemplo/pdf', codigo: 'ABCD-1234-EF56' });
    expect(m).toContain('Olá, Gabriel!');
    expect(m).toContain('pedido nº 00123');
    expect(m).toContain('https://exemplo/pdf');
    expect(m).toContain('ABCD-1234-EF56');
  });
});
