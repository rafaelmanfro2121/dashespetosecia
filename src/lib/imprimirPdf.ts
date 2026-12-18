/**
 * Janela de imprimir (a mesma do botão Imprimir) com um PDF já pronto, como o
 * pedido assinado. Dali a pessoa imprime ou escolhe "Salvar como PDF" e a pasta.
 *
 * O PDF vira uma imagem nítida (300 dpi) de cada página, exatamente como ele
 * é, e essa imagem é impressa numa folha A4 sem margem. Não depende do
 * visualizador de PDF do navegador, que nem sempre deixa imprimir direto.
 */

/** 210 mm a 300 dpi. */
const LARGURA_IMPRESSAO_PX = 2480;

/** Cada página do PDF como imagem (JPEG), na largura pedida. */
export async function paginasComoImagem(bytes: Uint8Array, larguraPx = LARGURA_IMPRESSAO_PX): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist');
  const { default: workerUrl } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const doc = await pdfjs.getDocument({ data: bytes.slice(0) }).promise;
  const imagens: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const pagina = await doc.getPage(n);
      const base = pagina.getViewport({ scale: 1 });
      const viewport = pagina.getViewport({ scale: larguraPx / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('sem canvas');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pagina.render({ canvasContext: ctx, viewport }).promise;
      imagens.push(canvas.toDataURL('image/jpeg', 0.92));
    }
  } finally {
    await doc.destroy();
  }
  return imagens;
}

const escapar = (t: string) => t.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Página de impressão: uma imagem por folha A4, sem margem (sem cabeçalho nem rodapé do navegador). */
export function htmlDeImpressao(imagens: string[], titulo: string): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escapar(titulo)}</title>
<style>@page{size:A4 portrait;margin:0}html,body{margin:0;padding:0;background:#fff}
img{display:block;width:210mm;height:297mm;page-break-after:always;break-after:page}
img:last-child{page-break-after:auto;break-after:auto}</style></head>
<body>${imagens.map(src => `<img src="${src}" alt="">`).join('')}</body></html>`;
}

let quadroAtual: HTMLIFrameElement | null = null;

/** Abre a janela de imprimir com estas imagens (uma por folha). */
export function imprimirImagens(imagens: string[], titulo: string): Promise<void> {
  quadroAtual?.remove();
  const quadro = document.createElement('iframe');
  quadro.title = titulo;
  quadro.setAttribute('aria-hidden', 'true');
  // Fora da vista; só existe para a impressão.
  Object.assign(quadro.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0', visibility: 'hidden' });
  quadroAtual = quadro;
  return new Promise((resolve, reject) => {
    quadro.onload = async () => {
      try {
        const doc = quadro.contentDocument!;
        await Promise.all(Array.from(doc.images).map(img => (img.complete ? Promise.resolve() : img.decode().catch(() => undefined))));
        // O nome sugerido em "Salvar como PDF" vem do título da página.
        // Fica com o nome do pedido enquanto a janela de imprimir estiver aberta.
        const tituloAntes = document.title;
        document.title = titulo;
        const janela = quadro.contentWindow!;
        let voltou = false;
        const voltarTitulo = () => { if (!voltou) { voltou = true; document.title = tituloAntes; } };
        janela.addEventListener('afterprint', voltarTitulo, { once: true });
        setTimeout(voltarTitulo, 120000);
        janela.focus();
        janela.print();
        resolve();
      } catch (e) {
        reject(e);
      }
    };
    quadro.srcdoc = htmlDeImpressao(imagens, titulo);
    document.body.appendChild(quadro);
  });
}

/** PDF pronto → janela de imprimir / salvar como PDF. */
export async function imprimirPdf(bytes: Uint8Array, titulo: string): Promise<void> {
  const imagens = await paginasComoImagem(bytes);
  await imprimirImagens(imagens, titulo);
}
