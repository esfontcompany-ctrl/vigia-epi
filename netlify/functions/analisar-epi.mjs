
// VIGIA EPI — Netlify Function usando Netlify AI Gateway + modelo com visão.
// A chave e a URL base são fornecidas automaticamente pelo AI Gateway em planos compatíveis.

const ALLOWED_PPE = [
  'Capacete',
  'Colete refletivo',
  'Óculos de proteção',
  'Luvas',
  'Botas de segurança',
  'Protetor auricular',
  'Máscara respiratória',
];

export const config = {
  path: '/api/analisar-epi',
  method: 'POST',
};

export default async (request) => {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Método não permitido.' }, { status: 405 });
  }

  try {
    const body = await request.json();
    const image = body?.image;
    const requested = Array.isArray(body?.requiredPpe) ? body.requiredPpe : ALLOWED_PPE;
    const requiredPpe = requested.filter((item) => ALLOWED_PPE.includes(item));

    if (typeof image !== 'string' || !image.startsWith('data:image/')) {
      return Response.json({ error: 'Imagem inválida.' }, { status: 400 });
    }
    if (image.length > 5_000_000) {
      return Response.json({ error: 'Imagem muito grande. Reduza a resolução da câmera.' }, { status: 413 });
    }
    if (!requiredPpe.length) {
      return Response.json({ detections: [] });
    }

    const apiKey = process.env.OPENAI_API_KEY;
    const baseUrl = process.env.OPENAI_BASE_URL;
    if (!apiKey || !baseUrl) {
      return Response.json({
        error: 'Netlify AI Gateway não está ativo neste site. Verifique se o projeto tem um deploy de produção e se o AI Gateway está habilitado no plano.'
      }, { status: 503 });
    }

    const prompt = `Você é um assistente de inspeção visual de EPIs. Analise a imagem de câmera de segurança.
EPIs exigidos: ${requiredPpe.join(', ')}.

Identifique as pessoas visíveis e avalie cada EPI exigido para cada pessoa.
REGRAS IMPORTANTES:
- Só inclua um EPI em "missing" quando houver evidência visual clara de que a pessoa não está usando aquele EPI.
- Se o item estiver pequeno, encoberto, fora do enquadramento, escuro ou impossível de avaliar, NÃO o marque como ausente; coloque-o em "uncertain".
- Não invente pessoas nem equipamentos. Não identifique rostos, nomes ou identidade.
- A imagem pode conter várias pessoas. Crie um resultado por pessoa.
- confidence deve ser um número entre 0 e 1 representando sua confiança na avaliação geral de ausência.
- Responda somente JSON válido, sem markdown, neste formato exato:
{"detections":[{"bbox":[0,0,640,360],"missing":["Capacete"],"uncertain":["Luvas"],"confidence":0.82}]}
- bbox é uma caixa aproximada [x,y,largura,altura] em pixels da imagem de 640x360. Se não conseguir estimar com segurança, use a imagem toda [0,0,640,360].
- Se nenhuma pessoa estiver visível, responda {"detections":[]}.`;

    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0.1,
        max_tokens: 700,
        response_format: { type: 'json_object' },
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            { type: 'image_url', image_url: { url: image, detail: 'high' } },
          ],
        }],
      }),
    });

    const raw = await response.json().catch(() => ({}));
    if (!response.ok) {
      return Response.json({
        error: raw?.error?.message || `Falha no serviço de IA (HTTP ${response.status}).`
      }, { status: 502 });
    }

    const content = raw?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return Response.json({ error: 'A IA não retornou uma análise válida.' }, { status: 502 });
    }

    let parsed;
    try { parsed = JSON.parse(content); }
    catch { return Response.json({ error: 'A resposta da IA não veio em JSON válido.' }, { status: 502 }); }

    const detections = Array.isArray(parsed.detections) ? parsed.detections : [];
    const safe = detections.slice(0, 12).map((d) => {
      const missing = Array.isArray(d.missing)
        ? d.missing.filter((item) => requiredPpe.includes(item))
        : [];
      const bbox = Array.isArray(d.bbox) && d.bbox.length === 4
        ? d.bbox.map((n) => Math.max(0, Math.min(640, Number(n) || 0)))
        : [0, 0, 640, 360];
      return {
        bbox,
        missing,
        confidence: Math.max(0, Math.min(1, Number(d.confidence) || 0)),
      };
    });

    return Response.json({ detections: safe });
  } catch (error) {
    return Response.json({ error: error?.message || 'Erro interno ao analisar a imagem.' }, { status: 500 });
  }
};
