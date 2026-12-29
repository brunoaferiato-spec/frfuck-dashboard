import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, BadgeDollarSign, ChevronDown, ReceiptText, Sparkles, TrendingUp, WalletCards } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { readSheet } from "read-excel-file/browser";

import {
  calcularPremiacaoSupervisorGrupo,
  calcularPremiacaoSupervisorLoja,
  regraSupervisor,
  getSalarioFixoSupervisor,
  calcularPremiacaoEspecialFuncionario,
  getRegraVendedorMecanico,
  getRegraAlinhador,
  getRegraAlinhadorIndividual,
  getRegraGerente,
  definirCompetenciaFolha,
  getCompetenciaFolha,
} from "@/lib/regrasComissao";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { MobileTabBar, useItensModulos } from "@/components/MobileTabBar";
import { Label } from "@/components/ui/label";
import {
  erroDuracaoAlmoco,
  minutosDuracaoAlmoco,
  textoDuracaoAlmoco,
} from "@shared/duracaoAlmoco";
import {
  computeFolhaLinha,
  computeSupervisor,
  createParcelasVale,
  findMetaForFuncionario,
  getConsultorRegraTexto,
  getPremiacaoAutomaticaDetalhes,
  getRecepcaoConfig,
  SUPERVISOR_RECORDE_GRUPO,
  SUPERVISOR_SALARIO_FIXO,
  type FolhaMensal,
  type ValeItem,
} from "@/lib/payrollStore";

const LOJAS = [
  { id: 1, nome: "Joinville" },
  { id: 2, nome: "Blumenau" },
  { id: 3, nome: "São José" },
  { id: 4, nome: "Florianópolis" },
  { id: 5, nome: "ACI Promoções" },
  { id: 6, nome: "São Leopoldo" },
  { id: 7, nome: "Gravataí" },
];

const ACI_SUPERVISORA_SALARIO_FIXO = 2400;
const CONSULTOR_GRAVATAI_SALARIO_FIXO_PJ = 2000;

// ======================================================
// CONSULTOR DE VENDAS — SÃO LEOPOLDO / GRAVATAÍ
// Regra mensal exclusiva das lojas 6 e 7.
// - Base: R$ 7,00 por carro
// - 200 carros: + R$ 300,00
// - 250 carros: R$ 10,00 por carro + R$ 500,00 adicional
// - 300 carros: R$ 12,00 por carro + R$ 1.000,00 adicional
// As premiações são acumulativas, exceto Gravataí a partir de 10/2026:
// lá ela recebe só a maior faixa atingida (300, 500 ou 1.000).
// ======================================================
const LOJAS_CONSULTOR_SUL_MENSAL = new Set([6, 7]);

function ehConsultorSulMensal(lojaId: number | string) {
  return LOJAS_CONSULTOR_SUL_MENSAL.has(Number(lojaId));
}

function consultorSulPremiacaoNaoAcumulativa(lojaId: number | string, ano: number, mes: number) {
  return Number(lojaId) === 7 && Number(ano) * 100 + Number(mes) >= 202610;
}

function calcularConsultorSulMensal(
  totalCarrosBruto: number,
  opcoes: { naoAcumulativa?: boolean } = {}
) {
  const totalCarros = Math.max(0, Number(totalCarrosBruto || 0));

  let valorPorCarro = 7;
  if (totalCarros >= 300) valorPorCarro = 12;
  else if (totalCarros >= 250) valorPorCarro = 10;

  let detalhesPremiacao: Array<{ descricao: string; valor: number }> = [];
  if (totalCarros >= 200) detalhesPremiacao.push({ descricao: "META 200 CARROS", valor: 300 });
  if (totalCarros >= 250) detalhesPremiacao.push({ descricao: "META 250 CARROS", valor: 500 });
  if (totalCarros >= 300) detalhesPremiacao.push({ descricao: "META 300 CARROS", valor: 1000 });

  // Não acumulativa: fica só a maior faixa atingida.
  if (opcoes.naoAcumulativa && detalhesPremiacao.length > 1) {
    detalhesPremiacao = [detalhesPremiacao[detalhesPremiacao.length - 1]];
  }

  const premiacao = detalhesPremiacao.reduce(
    (total, item) => total + Number(item.valor || 0),
    0
  );

  return {
    totalCarros,
    valorPorCarro,
    comissao: Number((totalCarros * valorPorCarro).toFixed(2)),
    premiacao,
    detalhesPremiacao,
  };
}

function getRegraConsultorSulTexto(totalCarrosBruto: number) {
  const calculado = calcularConsultorSulMensal(totalCarrosBruto);
  return `R$ ${calculado.valorPorCarro.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} / carro`;
}

// Faixas da comissão da supervisora (total de carros das 6 cidades).
const FAIXAS_SUPERVISORA_ACI = [
  { minimo: 0, maximo: 2399, faixa: "Até 2.399 carros", valorPorCarro: 0.5 },
  { minimo: 2400, maximo: 2699, faixa: "2.400 a 2.699 carros", valorPorCarro: 0.75 },
  { minimo: 2700, maximo: 2999, faixa: "2.700 a 2.999 carros", valorPorCarro: 1 },
  { minimo: 3000, maximo: 3199, faixa: "3.000 a 3.199 carros", valorPorCarro: 1.25 },
  { minimo: 3200, maximo: 4199, faixa: "3.200 a 4.199 carros", valorPorCarro: 1.5 },
  { minimo: 4200, maximo: null, faixa: "4.200 carros ou mais", valorPorCarro: 2 },
] as const;

function getValorPorCarroSupervisoraAci(totalCarrosBruto: number) {
  const totalCarros = Number(totalCarrosBruto || 0);
  const faixa = [...FAIXAS_SUPERVISORA_ACI]
    .reverse()
    .find((item) => totalCarros >= item.minimo);
  return faixa ? faixa.valorPorCarro : 0.5;
}

function calcularSupervisoraAci(args: {
  joinville: number;
  blumenau: number;
  saoJose: number;
  florianopolis: number;
  gravatai: number;
  saoLeopoldo: number;
}) {
  const totalCarros =
    Number(args.joinville || 0) +
    Number(args.blumenau || 0) +
    Number(args.saoJose || 0) +
    Number(args.florianopolis || 0) +
    Number(args.gravatai || 0) +
    Number(args.saoLeopoldo || 0);

  const valorPorCarro = getValorPorCarroSupervisoraAci(totalCarros);
  const comissao = Number((totalCarros * valorPorCarro).toFixed(2));

  return {
    totalCarros,
    valorPorCarro,
    comissao,
    totalComFixo: Number((ACI_SUPERVISORA_SALARIO_FIXO + comissao).toFixed(2)),
  };
}

const FUNCOES_FUNCIONARIO = [
  { id: "mecanico", nome: "Mecânico" },
  { id: "vendedor", nome: "Vendedor" },
  { id: "consultor_vendas", nome: "Consultor de Vendas" },
  { id: "alinhador", nome: "Alinhador" },
  { id: "aux_alinhador", nome: "Aux. Alinhador" },
  { id: "recepcionista", nome: "Recepcionista" },
  { id: "auxiliar_estoque", nome: "Auxiliar de Estoque" },
  { id: "lider_estoque", nome: "Líder de Estoque" },
  { id: "auxiliar_mecanico", nome: "Auxiliar de Mecânico" },
  { id: "auxiliar_limpeza", nome: "Auxiliar Limpeza" },
  { id: "caixa", nome: "Caixa" },
  { id: "caixa_lider", nome: "Caixa Líder" },
  { id: "administrativo", nome: "Administrativo" },
  { id: "gerente", nome: "Gerente" },
  { id: "supervisor", nome: "Supervisor" },
] as const;

type FuncaoFuncionarioId = (typeof FUNCOES_FUNCIONARIO)[number]["id"];
type TipoMetaFuncionario = "meta1" | "meta2" | "";

type FormEdicaoFuncionario = {
  nome: string;
  cpf: string;
  pix: string;
  dataNascimento: string;
  funcao: FuncaoFuncionarioId;
  tipoMeta: TipoMetaFuncionario;
  dataAdmissao: string;
  cargoConfianca: boolean;
  isPj: boolean;
  horarioEntrada1: string;
  duracaoAlmocoMinutos: string;
  horarioSaida2: string;
};

function criarFormEdicaoFuncionarioVazio(): FormEdicaoFuncionario {
  return {
    nome: "",
    cpf: "",
    pix: "",
    dataNascimento: "",
    funcao: "mecanico",
    tipoMeta: "",
    dataAdmissao: "",
    cargoConfianca: false,
    isPj: false,
    horarioEntrada1: "",
    duracaoAlmocoMinutos: "",
    horarioSaida2: "",
  };
}

function formatarDataInputFuncionario(value: unknown) {
  if (!value) return "";

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    return value.toISOString().slice(0, 10);
  }

  const raw = String(value).trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const data = new Date(raw);
  if (Number.isNaN(data.getTime())) return "";
  return data.toISOString().slice(0, 10);
}

function dataFuncionarioParaApi(value: string) {
  return new Date(`${value}T12:00:00.000Z`);
}

function labelFuncaoFuncionario(value: unknown, lojaId?: number) {
  const funcao = String(value || "");

  if (Number(lojaId) === 5 && funcao === "supervisor") {
    return "Supervisora de Consultor de Vendas - PJ";
  }

  return (
    FUNCOES_FUNCIONARIO.find((item) => item.id === funcao)?.nome ||
    textoOuNaoInformado(funcao)
  );
}


const ROTA_GESTAO_FUNCIONARIOS = "/funcionarios";
const IMPORT_ALIAS_STORAGE_KEY = "folha-importacao-aliases-v1";
const IMPORT_PENDENTE_STORAGE_KEY = "folha-importacao-pendente-v1";
const IMPORT_ADIANT_PENDENTE_STORAGE_KEY = "folha-importacao-adiant-pendente-v1";
const IMPORT_HOLERITE_PENDENTE_STORAGE_KEY = "folha-importacao-holerite-pendente-v1";
const CADASTRO_RETORNO_FOLHA_STORAGE_KEY = "folha-cadastro-retorno-v1";
const CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY = "folha-cadastro-concluido-v1";
// Ao ir da Folha para o cadastro de funcionários, guarda loja/mês/posição para voltar no mesmo lugar.
const FOLHA_RETORNO_STORAGE_KEY = "folha-retorno-v1";
const FOLHA_RETORNO_VALIDADE_MS = 2 * 60 * 60 * 1000;
let lojaFolhaAberta = "1";

type RetornoFolha = { lojaId: string; ano: number; mes: number; scrollY: number; em: number };

function lerRetornoFolha(): RetornoFolha | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(FOLHA_RETORNO_STORAGE_KEY);
    if (!raw) return null;
    const dados = JSON.parse(raw) as RetornoFolha;
    if (!dados?.em || Date.now() - Number(dados.em) > FOLHA_RETORNO_VALIDADE_MS) return null;
    return dados;
  } catch {
    return null;
  }
}

function irParaFuncionariosDaFolha(setLocation: (rota: string) => void) {
  if (typeof window !== "undefined") {
    const comp = getCompetenciaFolha();
    const hoje = new Date();
    try {
      window.sessionStorage.setItem(
        FOLHA_RETORNO_STORAGE_KEY,
        JSON.stringify({
          lojaId: lojaFolhaAberta,
          ano: comp?.ano ?? hoje.getFullYear(),
          mes: comp?.mes ?? hoje.getMonth() + 1,
          scrollY: window.scrollY || 0,
          em: Date.now(),
        })
      );
    } catch {
      // sem sessionStorage, só navega
    }
  }
  setLocation(ROTA_GESTAO_FUNCIONARIOS);
}

type SemanaImportacao = 1 | 2 | 3 | 4 | 5;
type FuncaoImportacao = "vendedor" | "mecanico";
type StatusItemImportacao =
  | "ok"
  | "possivel"
  | "nao_cadastrado"
  | "ignorado";

type ItemRelatorioImportacao = {
  id: string;
  nomeRelatorio: string;
  funcaoRelatorio: FuncaoImportacao;
  valor: number;
  funcionarioId: number | null;
  funcionarioNome: string | null;
  status: StatusItemImportacao;
  candidatoId: number | null;
  candidatoNome: string | null;
  scoreCandidato: number;
};

type ImportacaoSemanaState = {
  open: boolean;
  semana: SemanaImportacao;
  etapa: "arquivo" | "lendo" | "conferencia" | "importando" | "sucesso";
  arquivoNome: string;
  periodo: string;
  cidadeRelatorio: string;
  itens: ItemRelatorioImportacao[];
  mensagem: string;
  erro: string;
};

function criarImportacaoInicial(semana: SemanaImportacao): ImportacaoSemanaState {
  return {
    open: true,
    semana,
    etapa: "arquivo",
    arquivoNome: "",
    periodo: "",
    cidadeRelatorio: "",
    itens: [],
    mensagem: "",
    erro: "",
  };
}


type StatusItemAdiantamento = "ok" | "possivel" | "nao_cadastrado" | "ignorado";

type ItemAdiantamentoPdf = {
  id: string;
  pagina: number;
  nomePdf: string;
  valorLiquido: number;
  funcionarioId: number | null;
  funcionarioNome: string | null;
  status: StatusItemAdiantamento;
  candidatoId: number | null;
  candidatoNome: string | null;
  scoreCandidato: number;
};

type ImportacaoAdiantamentoState = {
  open: boolean;
  etapa: "arquivo" | "lendo" | "conferencia" | "importando" | "sucesso";
  arquivoNome: string;
  competencia: string;
  competenciaMes: number | null;
  competenciaAno: number | null;
  cidadeRelatorio: string;
  itens: ItemAdiantamentoPdf[];
  mensagem: string;
  erro: string;
};

function criarImportacaoAdiantamentoInicial(): ImportacaoAdiantamentoState {
  return {
    open: true,
    etapa: "arquivo",
    arquivoNome: "",
    competencia: "",
    competenciaMes: null,
    competenciaAno: null,
    cidadeRelatorio: "",
    itens: [],
    mensagem: "",
    erro: "",
  };
}


type EmprestimoCltPdf = {
  contrato: string;
  valor: number;
  descricaoOriginal: string;
};

type ItemHoleritePdf = {
  id: string;
  pagina: number;
  nomePdf: string;
  inss: number;
  valorLiquido: number;
  emprestimos: EmprestimoCltPdf[];
  funcionarioId: number | null;
  funcionarioNome: string | null;
  status: StatusItemAdiantamento;
  candidatoId: number | null;
  candidatoNome: string | null;
  scoreCandidato: number;
};

type ImportacaoHoleriteState = {
  open: boolean;
  etapa: "arquivo" | "lendo" | "conferencia" | "importando" | "sucesso";
  arquivoNome: string;
  competencia: string;
  competenciaMes: number | null;
  competenciaAno: number | null;
  cidadeRelatorio: string;
  itens: ItemHoleritePdf[];
  mensagem: string;
  erro: string;
};

function criarImportacaoHoleriteInicial(): ImportacaoHoleriteState {
  return {
    open: true,
    etapa: "arquivo",
    arquivoNome: "",
    competencia: "",
    competenciaMes: null,
    competenciaAno: null,
    cidadeRelatorio: "",
    itens: [],
    mensagem: "",
    erro: "",
  };
}

const MESES_PDF: Record<string, number> = {
  JANEIRO: 1,
  FEVEREIRO: 2,
  MARCO: 3,
  ABRIL: 4,
  MAIO: 5,
  JUNHO: 6,
  JULHO: 7,
  AGOSTO: 8,
  SETEMBRO: 9,
  OUTUBRO: 10,
  NOVEMBRO: 11,
  DEZEMBRO: 12,
};

function identificarCidadePdf(texto: string) {
  const normalizado = normalizarTextoImportacao(texto);

  if (normalizado.includes("SAO JOSE")) return "São José";
  if (normalizado.includes("JOINVILLE")) return "Joinville";
  if (normalizado.includes("BLUMENAU")) return "Blumenau";
  if (normalizado.includes("FLORIANOPOLIS")) return "Florianópolis";
  if (normalizado.includes("ACI PROMOCAO") || normalizado.includes("ACI PROMOCOES")) {
    return "ACI Promoções";
  }
  if (normalizado.includes("SAO LEOPOLDO")) return "São Leopoldo";
  if (normalizado.includes("GRAVATAI")) return "Gravataí";

  return "";
}

function identificarCompetenciaPdf(texto: string) {
  const normalizado = normalizarTextoImportacao(texto);
  const match = normalizado.match(
    /\b(JANEIRO|FEVEREIRO|MARCO|ABRIL|MAIO|JUNHO|JULHO|AGOSTO|SETEMBRO|OUTUBRO|NOVEMBRO|DEZEMBRO)\s+DE\s+(\d{4})\b/
  );

  if (!match) {
    return { label: "", mes: null as number | null, ano: null as number | null };
  }

  const mes = MESES_PDF[match[1]] || null;
  const ano = Number(match[2]) || null;
  const nomeMes = match[1].charAt(0) + match[1].slice(1).toLowerCase();

  return {
    label: `${nomeMes} de ${match[2]}`,
    mes,
    ano,
  };
}

function extrairValoresDinheiroLinha(linha: string) {
  return (linha.match(/\d{1,3}(?:\.\d{3})*,\d{2}/g) || [])
    .map((valor) => parseValorBR(valor))
    .filter((valor) => Number.isFinite(valor));
}

function encontrarNomeFuncionarioPdf(linhas: string[]) {
  for (const linha of linhas) {
    const match = linha.match(/^\s*\d+\s+(.+?)\s+\d{6}\s+\d+\s+\d+\s*$/);
    if (match?.[1]) {
      const nome = match[1].trim();
      if (nome && !/NOME DO FUNCIONARIO/i.test(nome)) return nome;
    }
  }

  const indiceCabecalho = linhas.findIndex((linha) =>
    normalizarTextoImportacao(linha).includes("NOME DO FUNCIONARIO")
  );

  if (indiceCabecalho >= 0) {
    for (let i = indiceCabecalho + 1; i <= indiceCabecalho + 4 && i < linhas.length; i += 1) {
      const match = linhas[i].match(/^\s*\d+\s+(.+?)\s+\d{6}(?:\s+.*)?$/);
      if (match?.[1]) return match[1].trim();
    }
  }

  return "";
}

function encontrarValorLiquidoPdf(linhas: string[]) {
  for (let i = 0; i < linhas.length; i += 1) {
    if (!normalizarTextoImportacao(linhas[i]).includes("VALOR LIQUIDO")) continue;

    for (let j = i; j <= i + 3 && j < linhas.length; j += 1) {
      const valores = extrairValoresDinheiroLinha(linhas[j]);
      if (valores.length > 0) {
        // Na linha do Valor Líquido o valor pago aparece à direita.
        return Number(valores[valores.length - 1] || 0);
      }
    }
  }

  // Fallback: Total de Vencimentos - Total de Descontos.
  for (let i = 0; i < linhas.length; i += 1) {
    const normalizada = normalizarTextoImportacao(linhas[i]);
    if (
      !normalizada.includes("TOTAL DE VENCIMENTOS") ||
      !normalizada.includes("TOTAL DE DESCONTOS")
    ) {
      continue;
    }

    for (let j = i + 1; j <= i + 3 && j < linhas.length; j += 1) {
      const valores = extrairValoresDinheiroLinha(linhas[j]);
      if (valores.length >= 2) {
        return Math.max(0, Number(valores[0] || 0) - Number(valores[1] || 0));
      }
    }
  }

  return null;
}

function agruparItensTextoPdf(items: any[]) {
  const palavras = items
    .filter((item: any) => item && typeof item.str === "string" && item.str.trim())
    .map((item: any) => ({
      texto: String(item.str).trim(),
      x: Number(item.transform?.[4] || 0),
      y: Number(item.transform?.[5] || 0),
    }))
    .sort((a: any, b: any) => {
      const diferencaY = b.y - a.y;
      return Math.abs(diferencaY) > 2.5 ? diferencaY : a.x - b.x;
    });

  const grupos: Array<{ y: number; palavras: Array<{ texto: string; x: number }> }> = [];

  for (const palavra of palavras) {
    let grupo = grupos.find((item) => Math.abs(item.y - palavra.y) <= 2.5);

    if (!grupo) {
      grupo = { y: palavra.y, palavras: [] };
      grupos.push(grupo);
    }

    grupo.palavras.push({ texto: palavra.texto, x: palavra.x });
  }

  return grupos
    .sort((a, b) => b.y - a.y)
    .map((grupo) =>
      grupo.palavras
        .sort((a, b) => a.x - b.x)
        .map((palavra) => palavra.texto)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
}

async function lerPdfAdiantamento(file: File) {
  const pdfjs = await import("pdfjs-dist");
  const workerModule = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;

  const bytes = new Uint8Array(await file.arrayBuffer());
  const documento = await pdfjs.getDocument({ data: bytes }).promise;

  const itensBrutos: Array<{
    pagina: number;
    nomePdf: string;
    valorLiquido: number;
  }> = [];

  let cidadeRelatorio = "";
  let competencia = "";
  let competenciaMes: number | null = null;
  let competenciaAno: number | null = null;
  let encontrouTipoAdiantamento = false;

  for (let paginaNumero = 1; paginaNumero <= documento.numPages; paginaNumero += 1) {
    const pagina = await documento.getPage(paginaNumero);
    const conteudo = await pagina.getTextContent();
    const linhas = agruparItensTextoPdf(conteudo.items as any[]);
    const textoPagina = linhas.join("\n");
    const textoPaginaNormalizado = normalizarTextoImportacao(textoPagina);
    if (textoPaginaNormalizado.includes("ADIANTAMENTO")) {
      encontrouTipoAdiantamento = true;
    }

    if (!cidadeRelatorio) cidadeRelatorio = identificarCidadePdf(textoPagina);

    if (!competencia) {
      const encontrada = identificarCompetenciaPdf(textoPagina);
      competencia = encontrada.label;
      competenciaMes = encontrada.mes;
      competenciaAno = encontrada.ano;
    }

    const nomePdf = encontrarNomeFuncionarioPdf(linhas);
    const valorLiquido = encontrarValorLiquidoPdf(linhas);

    if (nomePdf && valorLiquido !== null && Number.isFinite(valorLiquido)) {
      itensBrutos.push({
        pagina: paginaNumero,
        nomePdf,
        valorLiquido: Number(valorLiquido || 0),
      });
    }
  }

  if (!encontrouTipoAdiantamento) {
    throw new Error("Este PDF não parece ser um recibo de adiantamento.");
  }

  // Algumas folhas podem trazer a mesma pessoa mais de uma vez. Mantemos uma só.
  const unicos = new Map<string, (typeof itensBrutos)[number]>();
  for (const item of itensBrutos) {
    const chave = normalizarNomeImportacao(item.nomePdf);
    if (!unicos.has(chave)) unicos.set(chave, item);
  }

  return {
    cidadeRelatorio,
    competencia,
    competenciaMes,
    competenciaAno,
    itens: Array.from(unicos.values()),
  };
}


function encontrarInssHoleritePdf(linhas: string[]) {
  for (const linha of linhas) {
    const normalizada = normalizarTextoImportacao(linha);

    // O INSS principal do holerite usa o código 998.
    // Não somamos "INSS DIFERENÇA 13o SALARIO" nem outras rubricas.
    if (!/^\s*998\b/.test(normalizada)) continue;
    if (!normalizada.includes("I.N.S.S") && !normalizada.includes("INSS")) continue;

    const valores = extrairValoresDinheiroLinha(linha);
    if (valores.length > 0) {
      return Number(valores[valores.length - 1] || 0);
    }
  }

  return 0;
}

function encontrarEmprestimosCltPdf(linhas: string[]): EmprestimoCltPdf[] {
  const encontrados: EmprestimoCltPdf[] = [];

  for (const linha of linhas) {
    const normalizada = normalizarTextoImportacao(linha)
      .replace(/[º°]/g, " ")
      .replace(/\s+/g, " ");

    // Importar SOMENTE o desconto real do empréstimo.
    // Ignorar PROVISAO e ESTORNO.
    if (!normalizada.includes("DESC")) continue;
    if (!normalizada.includes("EMP")) continue;
    if (!normalizada.includes("CRED")) continue;
    if (!normalizada.includes("TRAB")) continue;
    if (normalizada.includes("PROVISAO") || normalizada.includes("ESTORNO")) continue;

    const valores = extrairValoresDinheiroLinha(linha);
    if (valores.length === 0) continue;

    const valor = Number(valores[valores.length - 1] || 0);
    if (!(valor > 0)) continue;

    const depoisTrabalho = normalizada.split("TRAB").slice(1).join("TRAB").trim();
    const semPrefixoNumero = depoisTrabalho
      .replace(/^(?:N|NO|NUMERO)\b[\s.:#-]*/i, "")
      .trim();

    const contratoMatch = semPrefixoNumero.match(/\b[A-Z0-9]{5,}\b/);
    const contrato = contratoMatch?.[0] || `PAG${encontrados.length + 1}`;

    encontrados.push({
      contrato,
      valor,
      descricaoOriginal: linha,
    });
  }

  // Evita duplicidade caso duas vias apareçam no mesmo agrupamento.
  const unicos = new Map<string, EmprestimoCltPdf>();
  for (const item of encontrados) {
    const chave = `${item.contrato}:${item.valor.toFixed(2)}`;
    if (!unicos.has(chave)) unicos.set(chave, item);
  }

  return Array.from(unicos.values());
}

function grupoIdEmprestimoCltPdf(args: {
  lojaId: number;
  funcionarioId: number;
  ano: number;
  mes: number;
  contrato: string;
}) {
  const contratoSeguro = normalizarTextoImportacao(args.contrato)
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40) || "SEMCONTRATO";

  return `emprestimo-clt-pdf-${args.lojaId}-${args.funcionarioId}-${args.ano}-${args.mes}-${contratoSeguro}`;
}

async function lerPdfHoleriteMensal(file: File) {
  const pdfjs = await import("pdfjs-dist");
  const workerModule = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;

  const bytes = new Uint8Array(await file.arrayBuffer());
  const documento = await pdfjs.getDocument({ data: bytes }).promise;

  const itensBrutos: Array<{
    pagina: number;
    nomePdf: string;
    inss: number;
    valorLiquido: number;
    emprestimos: EmprestimoCltPdf[];
  }> = [];

  let cidadeRelatorio = "";
  let competencia = "";
  let competenciaMes: number | null = null;
  let competenciaAno: number | null = null;
  let encontrouFolhaMensal = false;

  for (let paginaNumero = 1; paginaNumero <= documento.numPages; paginaNumero += 1) {
    const pagina = await documento.getPage(paginaNumero);
    const conteudo = await pagina.getTextContent();
    const linhas = agruparItensTextoPdf(conteudo.items as any[]);
    const textoPagina = linhas.join("\n");
    const textoPaginaNormalizado = normalizarTextoImportacao(textoPagina);

    if (textoPaginaNormalizado.includes("FOLHA MENSAL")) {
      encontrouFolhaMensal = true;
    }

    if (!cidadeRelatorio) cidadeRelatorio = identificarCidadePdf(textoPagina);

    if (!competencia) {
      const encontrada = identificarCompetenciaPdf(textoPagina);
      competencia = encontrada.label;
      competenciaMes = encontrada.mes;
      competenciaAno = encontrada.ano;
    }

    const nomePdf = encontrarNomeFuncionarioPdf(linhas);
    const valorLiquido = encontrarValorLiquidoPdf(linhas);
    const inss = encontrarInssHoleritePdf(linhas);
    const emprestimos = encontrarEmprestimosCltPdf(linhas);

    if (nomePdf && valorLiquido !== null && Number.isFinite(valorLiquido)) {
      itensBrutos.push({
        pagina: paginaNumero,
        nomePdf,
        inss: Number(inss || 0),
        valorLiquido: Number(valorLiquido || 0),
        emprestimos,
      });
    }
  }

  if (!encontrouFolhaMensal) {
    throw new Error(
      "Este PDF não parece ser uma Folha Mensal. Se for o recibo do dia 20, use a coluna Adiant."
    );
  }

  const unicos = new Map<string, (typeof itensBrutos)[number]>();

  for (const item of itensBrutos) {
    const chave = normalizarNomeImportacao(item.nomePdf);

    if (!unicos.has(chave)) {
      unicos.set(chave, item);
      continue;
    }

    // Caso uma segunda via traga algum detalhe que a primeira não trouxe,
    // preservamos a versão mais completa sem somar valores duplicados.
    const atual = unicos.get(chave)!;
    unicos.set(chave, {
      ...atual,
      inss: atual.inss || item.inss,
      valorLiquido: atual.valorLiquido || item.valorLiquido,
      emprestimos:
        atual.emprestimos.length >= item.emprestimos.length
          ? atual.emprestimos
          : item.emprestimos,
    });
  }

  return {
    cidadeRelatorio,
    competencia,
    competenciaMes,
    competenciaAno,
    itens: Array.from(unicos.values()),
  };
}

function normalizarTextoImportacao(value: unknown) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
}

function deveImportarEmprestimoClt(linha: {
  funcao?: string | null;
  nome?: string | null;
  loja_id?: number | string | null;
}) {
  const funcao = String(linha?.funcao || "");

  // Regra de negócio do Empréstimo CLT importado pela Folha Mensal:
  // - todos os vendedores;
  // - todos os mecânicos;
  // - todos os gerentes;
  // - alinhador: somente Milton de Blumenau.
  if (funcao === "vendedor" || funcao === "mecanico" || funcao === "gerente") return true;
  if (funcao !== "alinhador") return false;

  const nomeNormalizado = normalizarTextoImportacao(linha?.nome || "");
  return Number(linha?.loja_id || 0) === 2 && nomeNormalizado.includes("MILTON");
}

function normalizarNomeImportacao(value: unknown) {
  const ignorar = new Set(["DE", "DA", "DO", "DAS", "DOS", "E"]);

  return normalizarTextoImportacao(value)
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token && !ignorar.has(token))
    .join(" ");
}

function scoreNomesImportacao(a: string, b: string) {
  const aa = new Set(normalizarNomeImportacao(a).split(/\s+/).filter(Boolean));
  const bb = new Set(normalizarNomeImportacao(b).split(/\s+/).filter(Boolean));

  if (aa.size === 0 || bb.size === 0) return 0;

  let intersecao = 0;
  for (const token of aa) {
    if (bb.has(token)) intersecao += 1;
  }

  const uniao = new Set([...aa, ...bb]).size;
  return uniao > 0 ? intersecao / uniao : 0;
}

function lerAliasesImportacao(): Record<string, number> {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage.getItem(IMPORT_ALIAS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function salvarAliasImportacao(lojaId: number, nomeRelatorio: string, funcionarioId: number) {
  if (typeof window === "undefined") return;

  const aliases = lerAliasesImportacao();
  aliases[`${lojaId}:${normalizarTextoImportacao(nomeRelatorio)}`] = funcionarioId;
  window.localStorage.setItem(IMPORT_ALIAS_STORAGE_KEY, JSON.stringify(aliases));
}

function extrairDadosRelatorioSemanal(rows: unknown[][]) {
  const itens: Array<{
    nomeRelatorio: string;
    funcaoRelatorio: FuncaoImportacao;
    valor: number;
  }> = [];

  let cidadeRelatorio = "";
  let periodo = "";

  for (const row of rows.slice(0, 10)) {
    for (const cell of row) {
      const texto = String(cell ?? "").trim();
      if (!texto) continue;

      if (!cidadeRelatorio && /METAS POR COLABORADOR/i.test(texto)) {
        const match = texto.match(/^F\.\s*(.*?)\s*-\s*METAS POR COLABORADOR/i);
        if (match?.[1]) cidadeRelatorio = match[1].trim();
      }

      if (!periodo && /\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}/.test(texto)) {
        periodo = texto.match(/\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}\/\d{2}\/\d{4}/)?.[0] || "";
      }
    }
  }

  let bloco: FuncaoImportacao | "ignorar" | null = null;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] || [];
    const textos = row.map((cell) => normalizarTextoImportacao(cell));
    const primeiroTexto = textos.find(Boolean) || "";

    if (primeiroTexto === "VENDA") {
      bloco = "vendedor";
      continue;
    }

    if (primeiroTexto === "MECANICA") {
      bloco = "mecanico";
      continue;
    }

    if (primeiroTexto === "ALINHAMENTO") {
      bloco = "ignorar";
      continue;
    }

    if (bloco !== "vendedor" && bloco !== "mecanico") continue;

    const indiceColaborador = textos.findIndex((texto) => texto === "COLABORADOR");
    const indiceLiquidezSemPneu = textos.findIndex((texto) => {
      const limpo = texto.replace(/[^A-Z0-9]+/g, " ").replace(/\s+/g, " ").trim();
      return limpo === "LIQ S PNEUS" || limpo.includes("LIQ S PNEUS");
    });

    if (indiceColaborador < 0 || indiceLiquidezSemPneu < 0) continue;

    for (let j = i + 1; j < rows.length; j += 1) {
      const dataRow = rows[j] || [];
      const nome = String(dataRow[indiceColaborador] ?? "").trim();
      const nomeNormalizado = normalizarTextoImportacao(nome);

      if (!nomeNormalizado) break;
      if (nomeNormalizado.startsWith("TOTAIS")) break;
      if (["VENDA", "MECANICA", "ALINHAMENTO"].includes(nomeNormalizado)) break;

      const valorRaw = dataRow[indiceLiquidezSemPneu];
      const valor = typeof valorRaw === "number"
        ? valorRaw
        : parseValorBR(String(valorRaw ?? "0"));

      if (!nome || !Number.isFinite(Number(valor))) continue;

      itens.push({
        nomeRelatorio: nome,
        funcaoRelatorio: bloco,
        valor: Number(valor || 0),
      });
    }
  }

  return {
    cidadeRelatorio,
    periodo,
    itens,
  };
}

function money(value: number) {
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatarMoeda(value: number) {
  return `R$ ${money(Number(value || 0))}`;
}

function parseValorBR(value: string) {
  const raw = String(value || "").trim();

  if (!raw) return 0;

  const cleaned = raw.replace(/[R$\s]/g, "");

  if (cleaned.includes(",")) {
    return Number(cleaned.replace(/\./g, "").replace(",", "."));
  }

  return Number(cleaned);
}

function formatarDataBR(value: unknown) {
  if (!value) return "Não informado";

  const raw = String(value).trim();
  if (!raw) return "Não informado";

  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return `${iso[3]}/${iso[2]}/${iso[1]}`;
  }

  const data = new Date(raw);
  if (Number.isNaN(data.getTime())) return raw;

  return data.toLocaleDateString("pt-BR");
}

function dataValePadrao(ano: number, mes: number) {
  const hoje = new Date();
  const anoAtual = hoje.getFullYear();
  const mesAtual = hoje.getMonth() + 1;

  if (ano !== anoAtual || mes !== mesAtual) return "";

  const mm = String(mesAtual).padStart(2, "0");
  const dd = String(hoje.getDate()).padStart(2, "0");
  return `${anoAtual}-${mm}-${dd}`;
}


type ConferenciaValeStatus = "encontrado" | "nao_lancado" | "divergente" | "nao_identificado";
type ConferenciaValeValidacao = "pendente" | "validado" | "aceito_divergente" | "ignorado";

type ConferenciaValeItem = {
  id: string;
  dataVale: string;
  dataMensagem: string;
  hora: string;
  remetente: string;
  funcionarioWhatsapp: string;
  funcionarioId: number | null;
  funcionarioSistema: string | null;
  funcaoWhatsapp: string;
  valorTotal: number;
  valorConferencia: number;
  parcelas: number;
  motivo: string;
  status: ConferenciaValeStatus;
  validacao: ConferenciaValeValidacao;
  valoresSistema: number[];
};

type ConferenciaValeState = {
  open: boolean;
  arquivoNome: string;
  carregando: boolean;
  erro: string;
  aviso: string;
  totalMensagensVale: number;
  totalForaCompetencia: number;
  itens: ConferenciaValeItem[];
};

type IdentificacaoValeConferenciaState = {
  open: boolean;
  itemId: string | null;
  funcionarioId: string;
  busca: string;
};

function conferenciaValeInicial(): ConferenciaValeState {
  return {
    open: false,
    arquivoNome: "",
    carregando: false,
    erro: "",
    aviso: "",
    totalMensagensVale: 0,
    totalForaCompetencia: 0,
    itens: [],
  };
}

function limparWhatsApp(value: unknown) {
  return String(value ?? "")
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[\*_~`]/g, "")
    .trim();
}

function normalizarConferencia(value: unknown) {
  return limparWhatsApp(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toUpperCase();
}

function ehCabecalhoVale(value: string) {
  return /^(VALE|VALE ADIANTAMENTO|VALE ADIANTAMENTO DE SALARIO|VALE SALARIO|VALE COMISSAO)$/.test(
    normalizarConferencia(value)
  );
}

function numeroWhatsApp(value: string) {
  const raw = String(value || "").replace(/R\$/gi, "").replace(/\$/g, "").replace(/\s/g, "");
  if (!raw) return 0;
  if (raw.includes(",")) {
    const n = Number(raw.replace(/\./g, "").replace(",", "."));
    return Number.isFinite(n) ? n : 0;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function primeiroValorWhatsApp(value: string) {
  const m = String(value || "").match(/(?:R\$|\$)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:,\d{1,2})?|\d+(?:\.\d{1,2})?)/i);
  return m ? numeroWhatsApp(m[1]) : 0;
}

function campoWhatsApp(conteudo: string, nomes: string[]) {
  const normalizados = nomes.map(normalizarConferencia);
  for (const linhaRaw of String(conteudo || "").split("\n")) {
    const linha = limparWhatsApp(linhaRaw);
    const norm = normalizarConferencia(linha);
    for (const nome of normalizados) {
      if (!norm.startsWith(nome)) continue;
      const idx = linha.indexOf(":");
      if (idx >= 0) return limparWhatsApp(linha.slice(idx + 1));
      const palavras = nome.split(" ").length;
      return limparWhatsApp(linha.split(/\s+/).slice(palavras).join(" "));
    }
  }
  return "";
}

function dataIsoWhatsApp(dataCampo: string, dataMensagem: string) {
  const msg = String(dataMensagem || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!msg) return "";
  let ano = Number(msg[3]);
  const mesMsg = Number(msg[2]);
  let dia = Number(msg[1]);
  let mes = mesMsg;
  const completa = String(dataCampo || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  const parcial = String(dataCampo || "").match(/(\d{1,2})\/(\d{1,2})/);
  if (completa) {
    dia = Number(completa[1]); mes = Number(completa[2]); ano = Number(completa[3]);
  } else if (parcial) {
    dia = Number(parcial[1]); mes = Number(parcial[2]);
    if (mes - mesMsg > 6) ano -= 1;
  }
  return `${ano}-${String(mes).padStart(2,"0")}-${String(dia).padStart(2,"0")}`;
}

function motivoWhatsApp(conteudo: string) {
  const linhas = String(conteudo || "").split("\n");
  const partes: string[] = [];
  let lendo = false;
  for (const raw of linhas) {
    const linha = limparWhatsApp(raw);
    const norm = normalizarConferencia(linha);
    if (!lendo) {
      if (!norm.startsWith("MOTIVO")) continue;
      lendo = true;
      const idx = linha.indexOf(":");
      const inicial = idx >= 0 ? linha.slice(idx + 1) : linha.replace(/^\s*motivo\s*/i, "");
      if (limparWhatsApp(inicial)) partes.push(limparWhatsApp(inicial));
      continue;
    }
    if (!linha || linha.startsWith("@") || /MENSAGEM EDITADA/i.test(norm)) break;
    partes.push(linha);
  }
  return partes.join(" ").replace(/\s+/g," ").trim();
}

function nomesWhatsApp(conteudo: string) {
  const campo = campoWhatsApp(conteudo, ["Funcionário", "Funcionaria", "Funcionario", "Funcionários", "Funcionarias"]);
  if (campo) {
    return campo.split(/\s+(?:e|&)\s+|\s*[,;]\s*/i).map(limparWhatsApp).filter(Boolean);
  }
  const alternativos = ["Vendedor", "Vendedora", "Mecânico", "Mecanico", "Alinhador", "Estoquista"]
    .map((label) => campoWhatsApp(conteudo, [label]))
    .filter(Boolean);
  return alternativos;
}

function separarMensagensWhatsApp(texto: string) {
  const linhas = String(texto || "").replace(/\r\n/g,"\n").replace(/\r/g,"\n").split("\n");
  const mensagens: Array<{data:string;hora:string;remetente:string;conteudo:string}> = [];
  let atual: {data:string;hora:string;remetente:string;conteudo:string} | null = null;
  const a = /^\[(\d{1,2}\/\d{1,2}\/\d{2,4}),\s*(\d{1,2}:\d{2}(?::\d{2})?)\]\s*([^:]+):\s*(.*)$/;
  const b = /^(\d{1,2}\/\d{1,2}\/\d{2,4}),\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*-\s*([^:]+):\s*(.*)$/;
  for (const raw of linhas) {
    const linha = raw.replace(/[\u200e\u200f\ufeff]/g, "");
    const m = linha.match(a) || linha.match(b);
    if (m) {
      if (atual) mensagens.push(atual);
      const curto = m[1].match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
      const data = curto ? `${curto[1]}/${curto[2]}/20${curto[3]}` : m[1];
      atual = {data,hora:m[2],remetente:limparWhatsApp(m[3]),conteudo:m[4]};
    } else if (atual) {
      atual.conteudo += `\n${linha}`;
    }
  }
  if (atual) mensagens.push(atual);
  return mensagens;
}

function extrairValesWhatsApp(texto: string) {
  const mensagens = separarMensagensWhatsApp(texto);
  const mensagensVale = mensagens.filter((m) => ehCabecalhoVale(String(m.conteudo||"").split("\n")[0]||""));
  const itens: Array<Omit<ConferenciaValeItem,"funcionarioId"|"funcionarioSistema"|"status"|"validacao"|"valoresSistema">> = [];
  mensagensVale.forEach((m, idx) => {
    const nomes = nomesWhatsApp(m.conteudo);
    const funcao = campoWhatsApp(m.conteudo,["Função","Funcao","Setor"]);
    const dataVale = dataIsoWhatsApp(campoWhatsApp(m.conteudo,["Data"]),m.data);
    const motivo = motivoWhatsApp(m.conteudo) || campoWhatsApp(m.conteudo,["Item"]);
    const linhaValor = String(m.conteudo||"").split("\n").map(limparWhatsApp).find((l)=>normalizarConferencia(l).startsWith("VALOR")) || "";
    let valorTotal = primeiroValorWhatsApp(linhaValor);
    const textoLimpo = limparWhatsApp(m.conteudo).replace(/\n/g," ");
    const px = textoLimpo.match(/(\d+)\s*x\s*(?:de\s*)?(?:R\$|\$)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:,\d{1,2})?)/i);
    const qx = textoLimpo.match(/(?:em|fazer\s+em|parcelad[oa]\s+em)\s*(\d+)\s*x\b/i);
    const cada = textoLimpo.match(/(?:R\$|\$)?\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:,\d{1,2})?)\s*(?:PRA|PARA)\s+CADA/i);
    const parcelas = px ? Math.max(1,Number(px[1])) : qx ? Math.max(1,Number(qx[1])) : 1;
    const valorParcela = px ? numeroWhatsApp(px[2]) : 0;
    const valorCada = cada ? numeroWhatsApp(cada[1]) : 0;
    if (!valorTotal && valorCada && nomes.length) valorTotal = valorCada * nomes.length;
    const listaNomes = nomes.length ? nomes : [""];
    listaNomes.forEach((nome,iNome)=>{
      const individual = valorCada || valorTotal;
      itens.push({
        id:`wa-${idx}-${iNome}`,
        dataVale,
        dataMensagem:m.data,
        hora:m.hora,
        remetente:m.remetente,
        funcionarioWhatsapp:nome,
        funcaoWhatsapp:funcao,
        valorTotal:individual,
        valorConferencia:valorParcela || (parcelas>1 && individual>0 ? individual/parcelas : individual),
        parcelas,
        motivo,
      });
    });
  });
  return { mensagensVale: mensagensVale.length, itens };
}

async function lerTxtZipWhatsApp(file: File) {
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer); const bytes = new Uint8Array(buffer); const decoder = new TextDecoder("utf-8");
  let eocd=-1; for(let i=buffer.byteLength-22;i>=Math.max(0,buffer.byteLength-65557);i-=1){if(view.getUint32(i,true)===0x06054b50){eocd=i;break;}}
  if(eocd<0) throw new Error("ZIP inválido.");
  const total=view.getUint16(eocd+10,true); let off=view.getUint32(eocd+16,true);
  for(let n=0;n<total;n+=1){
    if(view.getUint32(off,true)!==0x02014b50) break;
    const metodo=view.getUint16(off+10,true), tam=view.getUint32(off+20,true), nomeLen=view.getUint16(off+28,true), extraLen=view.getUint16(off+30,true), comentarioLen=view.getUint16(off+32,true), local=view.getUint32(off+42,true);
    const nome=decoder.decode(bytes.slice(off+46,off+46+nomeLen));
    if(/\.txt$/i.test(nome)){
      const localNome=view.getUint16(local+26,true), localExtra=view.getUint16(local+28,true), inicio=local+30+localNome+localExtra, compactado=bytes.slice(inicio,inicio+tam);
      if(metodo===0) return decoder.decode(compactado);
      if(metodo===8){
        if(typeof DecompressionStream==="undefined") throw new Error("Seu navegador não suporta ZIP. Use o _chat.txt.");
        const stream=new Blob([compactado]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return decoder.decode(await new Response(stream).arrayBuffer());
      }
      throw new Error("Compactação do ZIP não suportada.");
    }
    off += 46+nomeLen+extraLen+comentarioLen;
  }
  throw new Error("Não encontrei o _chat.txt dentro do ZIP.");
}

async function lerConversaWhatsApp(file: File) {
  const nome=String(file.name||"").toLowerCase();
  if(nome.endsWith(".txt")) return file.text();
  if(nome.endsWith(".zip")) return lerTxtZipWhatsApp(file);
  throw new Error("Use o .zip ou .txt exportado pelo WhatsApp sem mídia.");
}

function formatarCpf(value: unknown) {
  const digits = String(value || "").replace(/\D/g, "");
  if (digits.length !== 11) return String(value || "Não informado");

  return digits.replace(
    /^(\d{3})(\d{3})(\d{3})(\d{2})$/,
    "$1.$2.$3-$4"
  );
}

function textoOuNaoInformado(value: unknown) {
  const texto = String(value ?? "").trim();
  return texto || "Não informado";
}

const FOLHA_PJ_CHAVES_V1 = new Set<string>(); // FOLHA_PJ_1PCT_V1

function normalizarChavePjV1(
  lojaId: unknown,
  nome: unknown
) {
  const loja =
    Number(lojaId || 0);

  const funcionario =
    String(nome || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  return `${loja}::${funcionario}`;
}


// REGRA_MECANICO_GRAVATAI_SETEMBRO_2026_V1
function aplicarMetaMecanicoGravataiSetembro2026(args: {
  meta: any;
  funcao: string;
  lojaId: number;
  ano: number;
  mes: number;
}) {
  const funcao =
    String(args.funcao || "")
      .trim()
      .toLowerCase();

  const ehRegraEspecial =
    Number(args.lojaId) === 7 &&
    Number(args.ano) === 2026 &&
    Number(args.mes) === 9 &&
    funcao === "mecanico";

  if (!ehRegraEspecial) {
    return args.meta;
  }

  return {
    ...(args.meta || {}),
    cidade: "7",
    funcao: "mecanico",
    tipoMeta: "gravatai-setembro-2026",
    regra:
      "ATÉ 7.999,99 = 10% | 8.000 A 9.999,99 = 12% | 10.000 A 14.999,99 = 15% | 15.000 OU MAIS = 17%",
  };
}

// Mês em que o funcionário cobriu a venda e a comissão é livre:
// o boleto não desconta INSS, adiantamento nem holerite.
const COMISSAO_LIVRE_NO_MES: { lojaId: number; nome: string; competencia: number }[] = [
  // Joinville - Leandro (administrativo) cobriu vendedor em 10/2026; em 11/2026 volta ao administrativo.
  { lojaId: 1, nome: "LEANDRO DA SILVA JERONIMO", competencia: 202610 },
];

// ACI PROMOÇÕES (loja 5): consultores recebem tudo dentro da folha (boleto zerado).
// Exceção: quem recebe por fora tem tudo no boleto, descontando só o vale.
const CONSULTORES_ACI_POR_FORA = ["DIOGO BALZANA"];

function nomeSemAcento(nome: string) {
  return String(nome || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase();
}

function consultorAciRecebePorFora(funcionarioNome: string) {
  const nome = nomeSemAcento(funcionarioNome);
  return CONSULTORES_ACI_POR_FORA.some((n) => nome.includes(n));
}

// Quanto lançar na folha de pagamento: comissão + premiação - vale (zero para quem recebe por fora).
function valorLancarFolhaAci(linha: { nome: string; totalComissao?: number; premiacao?: number; vale?: number }) {
  if (consultorAciRecebePorFora(linha.nome)) return 0;
  return Number((Number(linha.totalComissao || 0) + Number(linha.premiacao || 0) - Number(linha.vale || 0)).toFixed(2));
}

function temComissaoLivreNoMes(lojaId: number, funcionarioNome: string) {
  const comp = getCompetenciaFolha();
  if (!comp) return false;
  const competencia = comp.ano * 100 + comp.mes;
  const nome = String(funcionarioNome || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toUpperCase();
  return COMISSAO_LIVRE_NO_MES.some(
    (regra) =>
      regra.lojaId === Number(lojaId) &&
      regra.competencia === competencia &&
      regra.nome === nome
  );
}

function calcularBoletoAjustado(args: {
  quadrante: QuadranteKey;
  funcao: string;
  lojaId: number;
  funcionarioNome: string;
  isPj?: boolean;
  salario?: number;
  totalComissao: number;
  premiacao: number;
  vale: number;
  aluguel: number;
  inss: number;
  adiant: number;
  holerite: number;
  descontoFolhaProporcional?: number | null;
  boletoOriginal: number;
}) {
  const totalComissao = Number(args.totalComissao || 0);
  const premiacao = Number(args.premiacao || 0);
  const vale = Number(args.vale || 0);
  const aluguel = Number(args.aluguel || 0);
  const inss = Number(args.inss || 0);
  const adiant = Number(args.adiant || 0);
  const holerite = Number(args.holerite || 0);

  if (temComissaoLivreNoMes(args.lojaId, args.funcionarioNome)) {
    return Number((totalComissao + premiacao - vale - aluguel).toFixed(2));
  }

  // SUPERVISOR (ex.: Alisson Simas), em todas as cidades, mesmo marcado como PJ:
  // TOTAL (salário + comissão) + PREMIAÇÃO - VALE - ALUGUEL - ADIANTAMENTO = BOLETO.
  // Vem antes da regra PJ, que descontava R$ 6.500 de holerite e zerava o boleto.
  if (args.quadrante === "supervisor_pj") {
    return Number(
      (
        getSalarioFixoSupervisor() +
        totalComissao +
        premiacao -
        vale -
        aluguel -
        adiant
      ).toFixed(2)
    );
  }

  // FOLHA_PJ_1PCT_V1 — regra geral para funcionário marcado como PJ.
  // O 1% informativo NÃO participa deste cálculo.
  if (
    Boolean(args.isPj) ||
    FOLHA_PJ_CHAVES_V1.has(
      normalizarChavePjV1(
        args.lojaId,
        args.funcionarioNome
      )
    )
  ) {
    // PJ sem comissão (ex.: administrativo da ACI): o salário entra no boleto.
    // SALÁRIO + PREMIAÇÃO - VALE - ADIANTAMENTO - HOLERITE = BOLETO.
    if (args.quadrante === "salario_fixo") {
      return Number(
        (
          Number(args.salario || 0) +
          premiacao -
          vale -
          adiant -
          holerite
        ).toFixed(2)
      );
    }

    const baseLiquidaPj =
      totalComissao +
      premiacao -
      vale -
      aluguel;

    // Desconta o pagamento PJ (holerite) lançado; o que sobrar vai no boleto.
    // Sem valor lançado, considera os R$ 6.500 pagos pelo holerite.
    // O adiantamento é pago à parte, então também sai do boleto.
    const pagoPeloHolerite = holerite > 0 ? holerite : 6500;

    return Number(
      Math.max(
        0,
        baseLiquidaPj - adiant - pagoPeloHolerite
      ).toFixed(2)
    );
  }

  if (args.quadrante === "salario_fixo") {
  return premiacao - vale;
}

  if (args.quadrante === "recepcao") {
    // RECEPÇÃO - TODAS AS LOJAS:
    // A comissão da recepção fica registrada na folha, mas não compõe o boleto.
    // O boleto leva somente PREMIAÇÃO - VALE - ALUGUEL.
    return premiacao - vale - aluguel;
  }

  if (args.quadrante === "consultor_vendas") {
    return totalComissao + premiacao - vale - aluguel;
  }

  if (args.quadrante === "alinhador") {
    const nomeNormalizado = String(args.funcionarioNome || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim()
      .toUpperCase();

    const ehMiltonBlumenau =
      Number(args.lojaId) === 2 &&
      nomeNormalizado.includes("MILTON");

    // BLUMENAU - MILTON:
    // além de vale e aluguel, também desconta adiantamento.
    if (ehMiltonBlumenau) {
      return (
        totalComissao +
        premiacao -
        vale -
        aluguel -
        adiant
      );
    }

    return totalComissao + premiacao - vale - aluguel;
  }

if (
  args.quadrante === "consultor_vendas_mensal"
) {
  // ACI PROMOÇÕES (loja 5): consultor de vendas não tem boleto.
  // Tudo entra na folha (comissão + premiação - vale), então o boleto fica zerado.
  // Exceção (ex.: Diogo Balzana): recebe tudo por fora, no boleto, descontando só o vale.
  if (Number(args.lojaId) === 5) {
    if (consultorAciRecebePorFora(args.funcionarioNome)) {
      return Number((totalComissao + premiacao - vale).toFixed(2));
    }
    return 0;
  }

  // GRAVATAÍ (loja 7): as consultoras são PJ e possuem fixo mensal de R$ 2.000,00.
  // São Leopoldo mantém a regra anterior, sem fixo adicional.
  const salarioFixoPj =
    Number(args.lojaId) === 7 ? CONSULTOR_GRAVATAI_SALARIO_FIXO_PJ : 0;

  // Gravataí: o adiantamento também sai do boleto.
  const adiantConsultor = Number(args.lojaId) === 7 ? adiant : 0;

  return (
    salarioFixoPj +
    totalComissao +
    premiacao -
    vale -
    aluguel -
    adiantConsultor
  );
}

if (args.quadrante === "supervisora_consultores_pj") {
  return (
    ACI_SUPERVISORA_SALARIO_FIXO +
    totalComissao +
    premiacao -
    vale -
    aluguel -
    adiant
  );
}

  if (
    args.quadrante === "comissao_semanal" ||
    args.quadrante === "comissao_mensal" ||
    args.quadrante === "gerente"
  ) {
    const descontoFolha =
      args.descontoFolhaProporcional !== null &&
      args.descontoFolhaProporcional !== undefined
        ? Number(args.descontoFolhaProporcional || 0)
        : inss + adiant + holerite;

    return (
      totalComissao +
      premiacao -
      vale -
      aluguel -
      descontoFolha
    );
  }

  return Number(args.boletoOriginal || 0);
}

type QuadranteKey =
  | "pj" // FOLHA_QUADRANTE_PJ_V1
  | "pj_salario"
  | "gerente"
  | "comissao_semanal"
  | "consultor_vendas"
  | "consultor_vendas_mensal"
  | "comissao_mensal"
  | "alinhador"
  | "recepcao"
  | "supervisor_pj"
  | "supervisora_consultores_pj"
  | "salario_fixo";

type FuncaoSemanaComissao = "vendedor" | "mecanico";

type ComponenteFuncaoSemana = {
  funcao: FuncaoSemanaComissao;
  liquidez: number;
  percentual: number;
  comissao: number;
};

type TrocaFuncaoMes = {
  id: number;
  funcionarioId: number;
  lojaId: number;
  funcaoAnterior: string;
  funcaoNova: string;
  tipoMetaAnterior?: string | null;
  tipoMetaNovo?: string | null;
  dataMudanca: string | Date;
  quantidadeAnterior1: number;
  quantidadeAnterior2: number;
  valorFixoAnterior: number;
  usuarioNome?: string | null;
};

type SemanaComissaoVisual = 1 | 2 | 3 | 4 | 5;

type LinhaComQuadrante = FolhaMensal & {
  quadrante: QuadranteKey;
  funcaoSemana1?: FuncaoSemanaComissao | null;
  funcaoSemana2?: FuncaoSemanaComissao | null;
  funcaoSemana3?: FuncaoSemanaComissao | null;
  funcaoSemana4?: FuncaoSemanaComissao | null;
  funcaoSemana5?: FuncaoSemanaComissao | null;
  composicaoSemana1?: ComponenteFuncaoSemana[] | null;
  composicaoSemana2?: ComponenteFuncaoSemana[] | null;
  composicaoSemana3?: ComponenteFuncaoSemana[] | null;
  composicaoSemana4?: ComponenteFuncaoSemana[] | null;
  composicaoSemana5?: ComponenteFuncaoSemana[] | null;
  sem5Extra?: number;
  perc5Extra?: number;
  com5Extra?: number;
  percManual5Extra?: number | null;
  trocaFuncaoMes?: TrocaFuncaoMes | null;
  comissaoFuncaoAnterior?: number;
  descontoFolhaProporcional?: number | null;
  proporcaoNovaFuncao?: number | null;
  diasFuncaoAnterior?: number | null;
  diasFuncaoNova?: number | null;
};

function campoLiquidezSemanaVisual(semana: SemanaComissaoVisual) {
  return semana === 5 ? "sem5Extra" : `sem${semana}`;
}

function campoPercentualSemanaVisual(semana: SemanaComissaoVisual) {
  return semana === 5 ? "perc5Extra" : `perc${semana}`;
}

function campoComissaoSemanaVisual(semana: SemanaComissaoVisual) {
  return semana === 5 ? "com5Extra" : `com${semana}`;
}

function campoPercentualManualSemanaVisual(semana: SemanaComissaoVisual) {
  return semana === 5 ? "percManual5Extra" : `percManual${semana}`;
}

function semanaPersistenciaVisual(semana: SemanaComissaoVisual) {
  // semana=5 e semana=6 já são usadas internamente por gerente/ACI.
  // A quinta semana real da folha é persistida como semana=7.
  return semana === 5 ? 7 : semana;
}

function getComposicaoSemana(
  linha: LinhaComQuadrante | FolhaMensal,
  semana: SemanaComissaoVisual
): ComponenteFuncaoSemana[] {
  const raw = (linha as any)[`composicaoSemana${semana}`];
  if (Array.isArray(raw) && raw.length > 0) {
    return raw.filter(
      (item: any) =>
        (item?.funcao === "vendedor" || item?.funcao === "mecanico") &&
        Number(item?.liquidez || 0) >= 0
    );
  }

  const liquidez = Number((linha as any)[campoLiquidezSemanaVisual(semana)] || 0);
  const funcao = getFuncaoSemanaEfetiva(linha, semana);
  if (!funcao || liquidez <= 0) return [];

  return [{
    funcao,
    liquidez,
    percentual: Number((linha as any)[campoPercentualSemanaVisual(semana)] || 0),
    comissao: Number((linha as any)[campoComissaoSemanaVisual(semana)] || 0),
  }];
}

function getFuncaoSemanaEfetiva(
  linha: LinhaComQuadrante | FolhaMensal,
  semana: SemanaComissaoVisual
): FuncaoSemanaComissao | null {
  const historica = (linha as any)[`funcaoSemana${semana}`];
  if (historica === "vendedor" || historica === "mecanico") return historica;

  const atual = String((linha as any).funcao || "").toLowerCase();
  if (atual === "vendedor" || atual === "mecanico") {
    return atual as FuncaoSemanaComissao;
  }

  return null;
}

function getFuncoesComissaoAtivasNoMes(
  linha: LinhaComQuadrante
): FuncaoSemanaComissao[] {
  const funcoes = ([1, 2, 3, 4, 5] as const).flatMap((semana) =>
    getComposicaoSemana(linha, semana).map((item) => item.funcao)
  );

  return Array.from(new Set(funcoes));
}

function temMudancaFuncaoSemanalNoMes(linha: LinhaComQuadrante) {
  return getFuncoesComissaoAtivasNoMes(linha).length > 1;
}

function temMudancaFuncaoNoMes(linha: LinhaComQuadrante) {
  return Boolean(linha.trocaFuncaoMes) || temMudancaFuncaoSemanalNoMes(linha);
}

function labelFuncaoSemana(funcao: FuncaoSemanaComissao | null) {
  if (funcao === "mecanico") return "Mecânico";
  if (funcao === "vendedor") return "Vendedor";
  return "";
}

function getDescricaoFuncaoNoMes(linha: LinhaComQuadrante) {
  if (linha.trocaFuncaoMes) {
    return `${labelFuncaoFuncionario(
      linha.trocaFuncaoMes.funcaoAnterior,
      linha.loja_id
    )} → ${labelFuncaoFuncionario(
      linha.trocaFuncaoMes.funcaoNova,
      linha.loja_id
    )}`;
  }

  const diferentes = getFuncoesComissaoAtivasNoMes(linha);

  if (diferentes.length === 0) return labelFuncaoFuncionario(linha.funcao, linha.loja_id);
  if (diferentes.length === 1) return labelFuncaoSemana(diferentes[0]);

  return diferentes.map((funcao) => labelFuncaoSemana(funcao)).join(" + ");
}

function calcularProporcaoTrocaFuncao(
  dataMudanca: string | Date,
  ano: number,
  mes: number
) {
  const raw =
    dataMudanca instanceof Date
      ? dataMudanca.toISOString().slice(0, 10)
      : String(dataMudanca || "").slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const anoMudanca = Number(match[1]);
  const mesMudanca = Number(match[2]);
  const diaMudanca = Number(match[3]);
  if (anoMudanca !== ano || mesMudanca !== mes) return null;

  const totalDias = new Date(ano, mes, 0).getDate();
  const diaSeguro = Math.min(Math.max(1, diaMudanca), totalDias);
  const diasFuncaoAnterior = Math.max(0, diaSeguro - 1);
  const diasFuncaoNova = Math.max(0, totalDias - diaSeguro + 1);
  const proporcaoNovaFuncao = totalDias > 0 ? diasFuncaoNova / totalDias : 1;

  return {
    totalDias,
    diasFuncaoAnterior,
    diasFuncaoNova,
    proporcaoNovaFuncao,
  };
}

function funcaoAnteriorUsaFolhaFixa(funcao: string, lojaId: number, ano: number, mes: number) {
  const quadranteAnterior = getQuadrante(lojaId, funcao, ano, mes, null);
  return quadranteAnterior === "salario_fixo" || quadranteAnterior === "recepcao";
}

function quadranteDescontaFolhaCompleta(quadrante: QuadranteKey) {
  return (
    quadrante === "comissao_semanal" ||
    quadrante === "comissao_mensal" ||
    quadrante === "gerente"
  );
}


type CellEditorState = {
  open: boolean;
  funcionarioId: number | null;
  campo: keyof FolhaMensal | null;
  label: string;
  mode: "money" | "number";
  value: string;
};

type PremioEditorState = {
  open: boolean;
  funcionarioId: number | null;
  descricao: string;
  valor: string;
};

type ObsEditorState = {
  open: boolean;
  funcionarioId: number | null;
  novaObs: string;
};

type ValeEditorState = {
  open: boolean;
  funcionarioId: number | null;
  descricao: string;
  valor: string;
  parcelas: string;
  dataVale: string;
  repasseFranklyn: boolean;
};

type NegativoEditorState = {
  open: boolean;
  linha: LinhaComQuadrante | null;
};

type RegraSemanaEditorState = {
  open: boolean;
  linha: LinhaComQuadrante | null;
  semana: 1 | 2 | 3 | 4 | 5 | 7 | null;
};

type TransicaoFuncaoEditorState = {
  open: boolean;
  linha: LinhaComQuadrante | null;
  quantidadeAnterior1: string;
  quantidadeAnterior2: string;
  valorFixoAnterior: string;
  corrigindoData: boolean;
  novaDataMudanca: string;
};

function usaMetaSemanal(lojaId: number, ano: number, mes: number) {
  // Joinville, Blumenau, São Leopoldo e Gravataí sempre semanal
  if ([1, 2, 6, 7].includes(lojaId)) return true;

  // São José semanal a partir de maio/2026
  if (lojaId === 3) {
    if (ano > 2026) return true;
    if (ano === 2026 && mes >= 5) return true;
    return false;
  }

  // Florianópolis permanece mensal
  return false;
}

function usaMetaMensal(lojaId: number, ano: number, mes: number) {
  return !usaMetaSemanal(lojaId, ano, mes);
}

function getQuadrante(
  lojaId: number,
  funcao: string,
  ano: number,
  mes: number,
  tipoMeta?: string | null
): QuadranteKey {
  const semanal = usaMetaSemanal(lojaId, ano, mes);
  const mensal = usaMetaMensal(lojaId, ano, mes);

  if (funcao === "supervisor" && lojaId === 5) {
    return "supervisora_consultores_pj";
  }

  if (funcao === "supervisor") return "supervisor_pj";
  if (funcao === "gerente") {
  return "gerente";
}
  if (funcao === "consultor_vendas") {
  // ACI e as lojas 6/7 usam consultor mensal.
  if (lojaId === 5 || ehConsultorSulMensal(lojaId) || tipoMeta === "meta2") {
    return "consultor_vendas_mensal";
  }

  return "consultor_vendas";
}
  if (funcao === "alinhador" || funcao === "aux_alinhador") return "alinhador";
  if (funcao === "recepcionista") return "recepcao";

  if (semanal && (funcao === "vendedor" || funcao === "mecanico")) {
    return "comissao_semanal";
  }

  if (mensal && (funcao === "vendedor" || funcao === "mecanico")) {
    return "comissao_mensal";
  }

  return "salario_fixo";
}

function getQuadranteTitulo(key: QuadranteKey) {
  switch (key) {
    case "pj":
      return "Funcionários PJ";
    case "pj_salario":
      return "PJ - Salário";
    case "gerente":
      return "Gerente";
    case "comissao_semanal":
  return "Vendedor e Mecânico";
    case "consultor_vendas":
      return "Consultor de Vendas";
    case "comissao_mensal":
  return "Vendedor e Mecânico";
    case "alinhador":
      return "Alinhador";
    case "recepcao":
      return "Recepção";
      case "consultor_vendas_mensal":
  return "Consultor de Vendas Mensal";
    case "supervisor_pj":
      return "Supervisor - Contrato PJ";
    case "supervisora_consultores_pj":
      return "Supervisora de Consultor de Vendas - PJ";
    case "salario_fixo":
      return "Salário Fixo";
    default:
      return key;
  }
}

function getQuadranteDescricao(key: QuadranteKey) {
  switch (key) {
    case "pj":
      return "Contrato PJ • mantém a regra de comissão da função original";
    case "pj_salario":
      return "PJ sem liquidez • salário + premiação - vale - adiantamento - holerite = boleto";
    case "gerente":
      return "Funções de gerência";
    case "comissao_semanal":
      return "Vendedores e mecânicos com cálculo semanal";
    case "consultor_vendas":
      return "Consultores por carros na semana";
    case "comissao_mensal":
  return "Vendedores e mecânicos com cálculo mensal";
    case "alinhador":
      return "Alinhador e auxiliar de alinhador com cálculo mensal";
    case "recepcao":
      return "Recepção";
      case "consultor_vendas_mensal":
  return "Consultores por meta mensal";
    case "supervisor_pj":
      return "Supervisor com cálculo por liquidez das 4 lojas";
    case "supervisora_consultores_pj":
      return "Fixo de R$ 2.400,00 + comissão pelo total de carros das 6 cidades";
    case "salario_fixo":
      return "Funções sem quadrante específico";
    default:
      return "";
  }
}

function buildEmptyLine(args: {
  ano: number;
  mes: number;
  loja_id: number;
  funcionarioId: number;
  nome: string;
  funcao: string;
  tipoMeta?: "meta1" | "meta2" | "";
  regraMeta: string;
}): FolhaMensal {
  return {
    id: `${args.ano}-${args.mes}-${args.loja_id}-${args.funcionarioId}`,
    ano: args.ano,
    mes: args.mes,
    loja_id: args.loja_id,
    funcionarioId: args.funcionarioId,
    nome: args.nome,
    funcao: args.funcao,
    tipoMeta: args.tipoMeta,
    regraMeta: args.regraMeta,

    sem1: 0,
    perc1: 0,
    com1: 0,

    sem2: 0,
    perc2: 0,
    com2: 0,

    sem3: 0,
    perc3: 0,
    com3: 0,

    sem4: 0,
    perc4: 0,
    com4: 0,

    totalLiquidez: 0,
    totalComissao: 0,

    premiacoesManuais: [],
    premiacao: 0,

    vales: [],
    vale: 0,

    aluguel: 0,
    inss: 0,
    adiant: 0,
    holerite: 0,

    observacoes: [],

    boleto: 0,
  };
}

function exportBoletosCsv(rows: Array<{
  nome: string;
  cpf: string;
  pix: string;
  valor: number;
}>) {
  const cabecalho = [
    "Documento",
    "Nome",
    "Valor",
    "Banco",
    "Agencia com digito",
    "Conta com digito",
    "Conta Poupanca",
    "Chave Pix",
    "Observacao",
  ];

  const formatarCelulaCsv = (valor: string) => {
    const texto = String(valor ?? "");
    if (/[",\r\n]/.test(texto)) {
      return `"${texto.replace(/"/g, '""')}"`;
    }
    return texto;
  };

  const lines = rows.map((r) => {
    const cpf = String(r.cpf || "").replace(/\D/g, "");
    const nome = String(r.nome || "").trim();

    const valorNumero = Math.round(Number(r.valor || 0) * 100) / 100;
    const valor = Number.isInteger(valorNumero)
      ? String(valorNumero)
      : valorNumero.toFixed(2);

    const pixOriginal = String(r.pix || cpf).trim();
    const pixSomenteNumeros = pixOriginal.replace(/\D/g, "");
    const pix =
      pixSomenteNumeros.length === 11 && /^[\d.\-\s]+$/.test(pixOriginal)
        ? pixSomenteNumeros
        : pixOriginal;

    // O arquivo bancário exige o valor sem aspas e com ponto decimal quando
    // houver centavos (ex.: 1544.44). Valores inteiros permanecem sem .00.
    // Por isso o campo Valor não passa pelo escape padrão de CSV.
    return [
      formatarCelulaCsv(cpf),
      formatarCelulaCsv(nome),
      valor,
      "",
      "",
      "",
      "",
      formatarCelulaCsv(pix),
      "",
    ].join(",");
  });

  const csv = [cabecalho.join(","), ...lines].join("\r\n");

  const blob = new Blob(["\ufeff" + csv], {
    type: "text/csv;charset=utf-8;",
  });

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "boletos.csv";
  a.click();
  URL.revokeObjectURL(url);
}


// FOLHA_STATUS_BOLETO_V1
type StatusBoletoFolha =
  | "pendente"
  | "acertado"
  | "nao_pagar";

const STATUS_BOLETO_ACERTADO =
  "__STATUS_BOLETO__:ACERTO_REALIZADO";

const STATUS_BOLETO_NAO_PAGAR =
  "__STATUS_BOLETO__:NAO_PAGAR";

function isMarcadorStatusBoleto(
  texto: unknown
) {
  const valor =
    String(texto ?? "");

  return (
    valor ===
      STATUS_BOLETO_ACERTADO ||
    valor ===
      STATUS_BOLETO_NAO_PAGAR
  );
}

function getStatusBoletoLinha(
  linha:
    | {
        observacoes?: string[];
      }
    | null
    | undefined
): StatusBoletoFolha {
  const observacoes =
    Array.isArray(
      linha?.observacoes
    )
      ? linha!.observacoes!
      : [];

  if (
    observacoes.includes(
      STATUS_BOLETO_ACERTADO
    )
  ) {
    return "acertado";
  }

  if (
    observacoes.includes(
      STATUS_BOLETO_NAO_PAGAR
    )
  ) {
    return "nao_pagar";
  }

  return "pendente";
}

function boletoBloqueadoLinha(
  linha:
    | {
        observacoes?: string[];
      }
    | null
    | undefined
) {
  return (
    getStatusBoletoLinha(
      linha
    ) !== "pendente"
  );
}

function observacoesPublicasLinha(
  linha:
    | {
        observacoes?: string[];
      }
    | null
    | undefined
) {
  const observacoes =
    Array.isArray(
      linha?.observacoes
    )
      ? linha!.observacoes!
      : [];

  return observacoes.filter(
    (obs) =>
      !isMarcadorStatusBoleto(
        obs
      )
  );
}

function TabelaQuadrante({
  titulo,
  descricao,
  linhas,
  quadrante,
  onOpenCellEditor,
  onOpenPremioEditor,
  onOpenObsEditor,
  onOpenValeEditor,
  onOpenConferenciaVales,
  onOpenNegativoEditor,
  onOpenRegraSemanaEditor,
  onOpenFuncionarioDetalhe,
  onOpenTransicaoFuncao,
  onOpenImportacaoSemana,
  onOpenImportacaoAdiantamento,
  onOpenImportacaoHolerite,
  onOpenUmPorcentoEditor,
  onOpenImportacaoUmPorcento,
  umPorcentoByFuncionario,
  pjFuncionarioIds,
  onUpdateComposicaoSemanaPercentual,
  sem5Ativa,
}: {
  titulo: string;
  descricao: string;
  linhas: LinhaComQuadrante[];
  quadrante: QuadranteKey;
  onOpenCellEditor: (
    linha: LinhaComQuadrante,
    campo: keyof FolhaMensal,
    label: string,
    mode: "money" | "number"
  ) => void;
  onOpenPremioEditor: (linha: LinhaComQuadrante) => void;
  onOpenObsEditor: (linha: LinhaComQuadrante) => void;
  onOpenValeEditor: (linha: LinhaComQuadrante) => void;
  onOpenConferenciaVales: () => void;
  onOpenNegativoEditor: (linha: LinhaComQuadrante) => void;
  onOpenFuncionarioDetalhe: (linha: LinhaComQuadrante) => void;
  onOpenTransicaoFuncao: (linha: LinhaComQuadrante) => void;
  onOpenRegraSemanaEditor: (
    linha: LinhaComQuadrante,
    semana: 1 | 2 | 3 | 4 | 5 | 7
  ) => void;
  onOpenImportacaoSemana: (semana: SemanaImportacao) => void;
  onOpenImportacaoAdiantamento: () => void;
  onOpenImportacaoHolerite: () => void;
  onOpenUmPorcentoEditor: (linha: LinhaComQuadrante) => void;
  onOpenImportacaoUmPorcento: () => void;
  umPorcentoByFuncionario: Record<number, number>;
  pjFuncionarioIds: Set<number>;
  onUpdateComposicaoSemanaPercentual: (
    linha: LinhaComQuadrante,
    semana: SemanaComissaoVisual,
    funcao: FuncaoSemanaComissao,
    percentualManual: number | null
  ) => Promise<LinhaComQuadrante | null>;
  sem5Ativa: boolean;
}) {
  const [semanaMistaDetalhe, setSemanaMistaDetalhe] = useState<{
    linha: LinhaComQuadrante;
    semana: SemanaComissaoVisual;
  } | null>(null);
  const semanaMistaAbertaRef = useRef(false);
  // No celular a folha abre em cartões; "Tabela" mostra a grade completa.
  const [modoTabelaCelular, setModoTabelaCelular] = useState(false);
  // Cartões começam recolhidos (resumo); um toque abre para editar.
  const [cartoesAbertos, setCartoesAbertos] = useState<Set<string>>(() => new Set());

  function alternarCartao(id: string) {
    setCartoesAbertos((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }

  function abrirSemanaMistaDetalhe(
    linha: LinhaComQuadrante,
    semana: SemanaComissaoVisual
  ) {
    semanaMistaAbertaRef.current = true;
    setSemanaMistaDetalhe({ linha, semana });
  }

  function fecharSemanaMistaDetalhe() {
    // Marca como fechada antes de limpar o state. Isso impede que um onBlur
    // assíncrono do campo de percentual reabra o modal depois do clique em Fechar.
    semanaMistaAbertaRef.current = false;
    setSemanaMistaDetalhe(null);
  }

  if (linhas.length === 0) return null;

  const isPjSalario = quadrante === "pj_salario";
  const isSalarioFixo = quadrante === "salario_fixo" || isPjSalario;
  const temTransicaoNoQuadrante = linhas.some((linha) => Boolean(linha.trocaFuncaoMes));
  const isRecepcao = quadrante === "recepcao";
  const isSupervisor = quadrante === "supervisor_pj";
  const isSupervisoraAci = quadrante === "supervisora_consultores_pj";
  const isPjQuadrante = quadrante === "pj";
  const isPj = isSupervisor || isSupervisoraAci;

  const exibeUmPorcento =
    !isPjQuadrante &&
    linhas.some((linha) =>
      [
        "gerente",
        "vendedor",
        "mecanico",
        "alinhador",
      ].includes(
        String(linha.funcao || "")
      )
    );

  const recepcaoCompleta =
    isRecepcao && (linhas[0]?.loja_id === 3 || linhas[0]?.loja_id === 4);

    const isConsultor =
  quadrante === "consultor_vendas" ||
  quadrante === "consultor_vendas_mensal";

const isConsultorMeta2 =
  quadrante === "consultor_vendas_mensal";

const isConsultorGravataiPj =
  isConsultorMeta2 && Number(linhas[0]?.loja_id) === 7;

const isConsultorAci =
  isConsultorMeta2 && Number(linhas[0]?.loja_id) === 5;

  const isGerente =
  quadrante === "gerente";

// GERENTE_GRAVATAI_SEMANAL_V1
const isGerenteSaoJoseSemanal =
  isGerente &&
  (
    linhas[0]?.loja_id === 3 ||
    linhas[0]?.loja_id === 6 ||
    linhas[0]?.loja_id === 7
  );

const isMensalUnico =
  (quadrante === "comissao_mensal" && !isConsultorMeta2) ||
  quadrante === "alinhador" ||
  quadrante === "gerente";

  function getRegraConsultorTexto(linha: LinhaComQuadrante, carrosSemana: number) {
    if (ehConsultorSulMensal(linha.loja_id)) {
      return getRegraConsultorSulTexto(carrosSemana);
    }

    return getConsultorRegraTexto({
      cidade: linha.loja_id.toString(),
      tipoMeta: linha.tipoMeta,
      carrosSemana,
    });
  }

  function renderEditButton(
    linha: LinhaComQuadrante,
    campo: keyof FolhaMensal,
    label: string,
    mode: "money" | "number"
  ) {
    const rawValue = Number(linha[campo] || 0);
    const text =
      mode === "money" ? `R$ ${money(rawValue)}` : rawValue.toLocaleString("pt-BR");

    const campoTexto = String(campo);
    const campoSemanaMatch = campoTexto.match(/^sem([1-4])$/);
    const semanaCampo: SemanaComissaoVisual | null =
      campoTexto === "sem5Extra"
        ? 5
        : campoSemanaMatch
        ? (Number(campoSemanaMatch[1]) as 1 | 2 | 3 | 4)
        : null;
    const composicaoSemana = semanaCampo
      ? getComposicaoSemana(linha, semanaCampo)
      : [];
    const semanaMista = composicaoSemana.length > 1;
    const mudouFuncao = semanaCampo ? temMudancaFuncaoSemanalNoMes(linha) : false;
    const funcaoSemana = semanaCampo
      ? getFuncaoSemanaEfetiva(linha, semanaCampo)
      : null;

    const classeMudanca = semanaMista
      ? "border-orange-400/65 bg-orange-500/[0.12] shadow-[inset_0_0_24px_rgba(251,146,60,0.07)]"
      : mudouFuncao && funcaoSemana === "mecanico"
        ? "border-orange-400/55 bg-orange-500/[0.10] shadow-[inset_0_0_22px_rgba(251,146,60,0.05)]"
        : mudouFuncao && funcaoSemana === "vendedor"
        ? "border-fr-d4af37/55 bg-fr-d4af37/[0.09] shadow-[inset_0_0_22px_rgba(212,175,55,0.05)]"
        : "border-white/[0.07] bg-fr-101010";

    return (
      <button
        type="button"
        onClick={() =>
          semanaMista && semanaCampo
            ? abrirSemanaMistaDetalhe(linha, semanaCampo)
            : onOpenCellEditor(linha, campo, label, mode)
        }
        title={
          semanaMista
            ? `SEM${semanaCampo} com ${composicaoSemana.length} funções • clique para ver o detalhamento`
            : mudouFuncao && funcaoSemana
            ? `${labelFuncaoSemana(funcaoSemana)} nesta semana • houve mudança de função no mês`
            : undefined
        }
        className={`w-full flex min-h-[42px] flex-col items-end justify-center whitespace-nowrap rounded-xl border px-3 py-2 font-bold shadow-inner shadow-black/30 transition-all duration-200 hover:border-fr-d4af37/45 hover:bg-fr-d4af37/[0.045] hover:shadow-[0_0_20px_rgba(212,175,55,0.06)] ${classeMudanca} ${
  rawValue > 0
    ? ["sem1", "sem2", "sem3", "sem4", "sem5Extra", "premiacao"].includes(String(campo))
      ? "text-green-400"
      : ["vale", "aluguel", "inss", "adiant", "holerite"].includes(String(campo))
        ? "text-red-400"
        : "text-white"
    : "text-white"
}`}
      >
        <span>{text}</span>
        {semanaMista ? (
          <span className="mt-0.5 text-[9px] font-extrabold uppercase tracking-[0.09em] text-orange-300">
            {composicaoSemana.length} funções
          </span>
        ) : mudouFuncao && funcaoSemana ? (
          <span
            className={`mt-0.5 text-[9px] font-extrabold uppercase tracking-[0.09em] ${
              funcaoSemana === "mecanico" ? "text-orange-300" : "text-fri-f2d675"
            }`}
          >
            {labelFuncaoSemana(funcaoSemana)}
          </span>
        ) : null}
      </button>
    );
  }

  function renderRegraButton(
    linha: LinhaComQuadrante,
    semana: SemanaComissaoVisual
  ) {
    const composicaoSemana = getComposicaoSemana(linha, semana);
    if (composicaoSemana.length > 1) {
      return (
        <button
          type="button"
          onClick={() => abrirSemanaMistaDetalhe(linha, semana)}
          className="font-bold text-orange-300 hover:text-orange-200 hover:underline underline-offset-4 whitespace-nowrap"
          title="Clique para ver a comissão calculada separadamente por função"
        >
          {composicaoSemana.length} funções
        </button>
      );
    }

    if (isConsultorMeta2) {
      return (
        <button
          type="button"
          onClick={() => onOpenRegraSemanaEditor(linha, 1)}
          className="text-yellow-300 font-semibold whitespace-nowrap hover:underline underline-offset-4"
          title="Clique para visualizar a meta do consultor"
        >
          {getRegraConsultorTexto(linha, Number(linha.sem1 || 0))}
        </button>
      );
    }

    const manualValue = Number(
      (linha as any)[campoPercentualManualSemanaVisual(semana)] || 0
    );
    const funcaoHistoricaSemana = getFuncaoSemanaEfetiva(linha, semana);
    const funcaoRegra =
      funcaoHistoricaSemana ||
      (linha.funcao === "gerente" &&
      (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7)
        ? "vendedor"
        : linha.funcao);

    const meta = findMetaForFuncionario({
      funcionarioNome: linha.nome,
      funcao: funcaoRegra,
      cidade: linha.loja_id.toString(),
      tipoMeta: linha.tipoMeta,
    });

    // CORRECAO_GRAVATAI_SETEMBRO_ANO_MES_V2
    const metaCompetencia =
      aplicarMetaMecanicoGravataiSetembro2026({
        meta,
        funcao: funcaoRegra,
        lojaId: Number(linha.loja_id),
        ano: Number(linha.ano),
        mes: Number(linha.mes),
      });

    const liquidezSemana = Number(
      (linha as any)[campoLiquidezSemanaVisual(semana)] || 0
    );

    const calculadoOriginal = computeFolhaLinha({
      meta: metaCompetencia,
      funcao: funcaoRegra,
      cidade: linha.loja_id.toString(),
      funcionarioNome: linha.nome,
      tipoMeta: linha.tipoMeta,
      sem1: semana === 5 ? liquidezSemana : linha.sem1,
      sem2: semana === 5 ? 0 : linha.sem2,
      sem3: semana === 5 ? 0 : linha.sem3,
      sem4: semana === 5 ? 0 : linha.sem4,
      premiacoesManuais: [],
      vales: [],
      aluguel: 0,
      inss: 0,
      adiant: 0,
      holerite: 0,
    });

    const percentualAutomatico = Number(
      semana === 5
        ? calculadoOriginal.perc1
        : semana === 1
        ? calculadoOriginal.perc1
        : semana === 2
        ? calculadoOriginal.perc2
        : semana === 3
        ? calculadoOriginal.perc3
        : calculadoOriginal.perc4
    );

    const manual =
      !(
        linha.funcao === "gerente" &&
        (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7)
      ) &&
      manualValue > 0 &&
      percentualAutomatico > 0 &&
      Math.abs(manualValue - percentualAutomatico) > 0.001;
    const regraClassName = manual
      ? "text-orange-400 font-bold hover:underline underline-offset-4"
      : "text-yellow-300 font-semibold hover:underline underline-offset-4";

    const semanaEditor = semana === 5 ? 7 : semana;

    if (isConsultor) {
      const valorAplicado = Number(
        (linha as any)[campoPercentualSemanaVisual(semana)] || 0
      );
      return (
        <button
          type="button"
          onClick={() => onOpenRegraSemanaEditor(linha, semanaEditor)}
          className={regraClassName}
        >
          {valorAplicado > 0
            ? `R$ ${money(valorAplicado)} / carro`
            : getRegraConsultorTexto(linha, liquidezSemana)}
        </button>
      );
    }

    if (isRecepcao) {
      const config = getRecepcaoConfig(linha.nome, linha.loja_id.toString());
      const valor = semana === 1 ? config.valorVenda : config.valorEntrada;
      return (
        <button
          type="button"
          onClick={() => onOpenRegraSemanaEditor(linha, semanaEditor)}
          className={regraClassName}
        >
          R$ {money(valor)}
        </button>
      );
    }

    if (isSupervisor) {
      const premio = Number((linha as any)[campoComissaoSemanaVisual(semana)] || 0);
      return (
        <button
          type="button"
          onClick={() => onOpenRegraSemanaEditor(linha, semanaEditor)}
          className={regraClassName}
        >
          R$ {money(premio)}
        </button>
      );
    }

    const percentual =
      linha.funcao === "gerente" &&
      (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7)
        ? percentualAutomatico
        : Number((linha as any)[campoPercentualSemanaVisual(semana)] || 0);

    return (
      <button
        type="button"
        onClick={() => onOpenRegraSemanaEditor(linha, semanaEditor)}
        className={regraClassName}
      >
        {percentual.toFixed(2)}%
      </button>
    );
  }

  const temSemanas =
    !isSalarioFixo && !isRecepcao && !isPj && !isMensalUnico && !isConsultorMeta2 && !isGerente;
  const temLiquidezMensal =
    !isSalarioFixo && !isRecepcao && !isPj && isMensalUnico && !isConsultorMeta2 && !isGerente;
  // Quadros com colunas próprias (gerente, consultor, recepção, supervisor):
  // o cartão mostra o resumo e a edição dessas colunas fica na tabela.
  const detalheSoNaTabela = isGerente || isConsultorMeta2 || isRecepcao || isPj;

  function campoCartao(rotulo: string, conteudo: ReactNode) {
    return (
      <div key={rotulo} className="min-w-0">
        <p className="mb-1 truncate text-[10px] font-bold uppercase tracking-[0.1em] text-gray-500">{rotulo}</p>
        {conteudo}
      </div>
    );
  }

  function renderCartaoCelular(linha: LinhaComQuadrante) {
    const bloqueado = boletoBloqueadoLinha(linha);
    const premiacaoTotal =
      linha.premiacao +
      ((linha as any).detalhesGrupo || []).reduce(
        (acc: number, item: any) => acc + Number(item.valor || 0),
        0
      );
    const ehPjLinha = pjFuncionarioIds.has(Number(linha.funcionarioId));
    const semanas: SemanaComissaoVisual[] = sem5Ativa ? [1, 2, 3, 4, 5] : [1, 2, 3, 4];
    const temObs = observacoesPublicasLinha(linha).length > 0;
    const mostraUmPorcento =
      exibeUmPorcento &&
      ["gerente", "vendedor", "mecanico", "alinhador"].includes(String(linha.funcao || ""));
    const aberto = cartoesAbertos.has(String(linha.id));
    const descontos =
      Number(linha.vale || 0) +
      Number(linha.aluguel || 0) +
      Number(linha.inss || 0) +
      Number(linha.adiant || 0) +
      Number(linha.holerite || 0);

    return (
      <div
        key={linha.id}
        className={`rounded-2xl border transition-colors ${
          bloqueado
            ? "border-red-500/35 bg-red-950/25"
            : aberto
            ? "border-fr-d4af37/30 bg-fr-0f0f0f"
            : "border-white/[0.07] bg-fr-0d0d0d"
        }`}
      >
        <div className="flex items-stretch">
          <button
            type="button"
            onClick={() => alternarCartao(String(linha.id))}
            aria-expanded={aberto}
            className="flex min-w-0 flex-1 items-start justify-between gap-3 p-3.5 text-left active:bg-white/[0.02]"
          >
            <div className="min-w-0">
              <p className="truncate text-[15px] font-bold leading-tight text-white">{linha.nome}</p>
              <p className="mt-0.5 truncate text-xs text-gray-500">
                {isSupervisoraAci ? "Supervisora de Consultor de Vendas - PJ" : getDescricaoFuncaoNoMes(linha)}
                {ehPjLinha ? " • PJ" : ""}
                {temObs ? " • tem OBS" : ""}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {isConsultorAci && !consultorAciRecebePorFora(linha.nome) ? (
                <div className="text-right">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-gray-500">Lançar na folha</p>
                  <p className={`text-[17px] font-black leading-tight ${valorLancarFolhaAci(linha) < 0 ? "text-red-500" : "text-green-400"}`}>
                    R$ {money(valorLancarFolhaAci(linha))}
                  </p>
                </div>
              ) : (
                <div className="text-right">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-gray-500">Boleto</p>
                  <p className={`text-[17px] font-black leading-tight ${linha.boleto < 0 ? "text-red-500" : "text-green-400"}`}>
                    R$ {money(linha.boleto)}
                  </p>
                </div>
              )}
              <ChevronDown className={`h-5 w-5 text-gray-500 transition-transform ${aberto ? "rotate-180 text-fri-f2d675" : ""}`} />
            </div>
          </button>
        </div>

        {!aberto && (
          <div className="grid grid-cols-3 gap-px overflow-hidden rounded-b-2xl border-t border-white/[0.05] bg-white/[0.04] text-center">
            {[
              { rotulo: isSalarioFixo ? "Salário" : "Comissão", valor: isSalarioFixo ? Number(linha.sem1 || 0) : linha.totalComissao, cor: "text-yellow-300" },
              { rotulo: "Premiação", valor: premiacaoTotal, cor: premiacaoTotal > 0 ? "text-green-400" : "text-gray-300" },
              { rotulo: "Descontos", valor: descontos, cor: descontos > 0 ? "text-red-400" : "text-gray-300" },
            ].map((item) => (
              <div key={item.rotulo} className="bg-fr-0d0d0d px-1.5 py-2">
                <p className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-gray-600">{item.rotulo}</p>
                <p className={`mt-0.5 truncate text-[12.5px] font-bold ${item.cor}`}>R$ {money(item.valor)}</p>
              </div>
            ))}
          </div>
        )}

        {aberto && (
        <div className="px-3.5 pb-3.5">
        {linha.boleto < 0 && (
          <button
            type="button"
            onClick={() => onOpenNegativoEditor(linha)}
            className="mb-1 w-full rounded-xl border border-red-500/35 bg-red-500/[0.08] px-3 py-2 text-left text-xs font-semibold text-red-300"
          >
            Boleto negativo • toque para tratar
          </button>
        )}

        {temMudancaFuncaoNoMes(linha) && (
          <button
            type="button"
            onClick={() => linha.trocaFuncaoMes && onOpenTransicaoFuncao(linha)}
            className="mt-2 w-full rounded-xl border border-orange-400/35 bg-orange-500/[0.08] px-3 py-2 text-left text-xs font-semibold text-orange-200"
          >
            Mudança de função no mês
            {linha.trocaFuncaoMes
              ? ` • ${formatarDataBR(linha.trocaFuncaoMes.dataMudanca)} • toque para ajustar`
              : ""}
          </button>
        )}

        {isSalarioFixo && (
          <div className="mt-3">{campoCartao("Salário", renderEditButton(linha, "sem1", "Salário", "money"))}</div>
        )}

        {temSemanas && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {semanas.map((semana) =>
              campoCartao(
                `SEM${semana}`,
                <div className="space-y-1">
                  {renderEditButton(
                    linha,
                    campoLiquidezSemanaVisual(semana) as keyof FolhaMensal,
                    isConsultor ? `Quantidade SEM${semana}` : `Liquidez SEM${semana}`,
                    isConsultor ? "number" : "money"
                  )}
                  <div className="text-right text-xs">{renderRegraButton(linha, semana)}</div>
                </div>
              )
            )}
          </div>
        )}

        {temLiquidezMensal && (
          <div className="mt-3 grid grid-cols-[1fr_auto] items-end gap-2">
            {campoCartao("Liquidez do mês", renderEditButton(linha, "sem1", "Liquidez do mês", "money"))}
            <div className="pb-2.5 text-xs">{renderRegraButton(linha, 1)}</div>
          </div>
        )}

        {!isSalarioFixo && (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2 text-xs">
            {(temSemanas || temLiquidezMensal) && (
              <span className="text-gray-400">
                {isConsultor ? "Carros" : "Liquidez"}{" "}
                <b className="text-white">
                  {isConsultor ? linha.totalLiquidez.toLocaleString("pt-BR") : `R$ ${money(linha.totalLiquidez)}`}
                </b>
              </span>
            )}
            <span className="ml-auto text-gray-400">
              Comissão <b className="text-yellow-300">R$ {money(linha.totalComissao)}</b>
            </span>
          </div>
        )}

        {detalheSoNaTabela && (
          <p className="mt-2 text-[11px] text-gray-600">
            Os detalhes deste quadro ficam em "Tabela", no topo do quadro.
          </p>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          {!isConsultorAci &&
            campoCartao(
              "Premiação",
              <button
                type="button"
                onClick={() => onOpenPremioEditor(linha)}
                className={`flex min-h-[42px] w-full items-center justify-end rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold ${
                  premiacaoTotal > 0 ? "text-green-400" : "text-white"
                }`}
              >
                R$ {money(premiacaoTotal)}
              </button>
            )}
          {campoCartao(
            "Vale",
            <button
              type="button"
              onClick={() => onOpenValeEditor(linha)}
              className={`flex min-h-[42px] w-full items-center justify-end rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold ${
                linha.vale > 0 ? "text-red-400" : "text-white"
              }`}
            >
              R$ {money(linha.vale)}
            </button>
          )}
          {!isPjSalario && campoCartao("Aluguel", renderEditButton(linha, "aluguel", "Aluguel", "money"))}
          {!isPj && !isPjSalario && !ehPjLinha && campoCartao("INSS", renderEditButton(linha, "inss", "INSS", "money"))}
          {campoCartao("Adiantamento", renderEditButton(linha, "adiant", "Adiantamento", "money"))}
          {!isPj &&
            campoCartao(
              ehPjLinha && !isPjSalario ? "Pagamento PJ" : "Holerite",
              renderEditButton(linha, "holerite", ehPjLinha && !isPjSalario ? "Pagamento PJ" : "Holerite", "money")
            )}
          {mostraUmPorcento &&
            campoCartao(
              "1% (informativo)",
              <button
                type="button"
                onClick={() => onOpenUmPorcentoEditor(linha)}
                className="flex min-h-[42px] w-full items-center justify-end rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.045] px-3 py-2 font-bold text-fri-f2d675"
              >
                R$ {money(Number(umPorcentoByFuncionario[Number(linha.funcionarioId)] || 0) * 0.01)}
              </button>
            )}
        </div>

        <button
          type="button"
          onClick={() => onOpenObsEditor(linha)}
          className={`mt-3 flex min-h-[40px] w-full items-center justify-center rounded-xl text-xs font-bold ${
            temObs
              ? "bg-red-600 text-white"
              : "border border-white/[0.07] bg-white/[0.02] text-gray-400"
          }`}
        >
          {temObs ? `Observações (${observacoesPublicasLinha(linha).length})` : "Adicionar observação"}
        </button>

        <button
          type="button"
          onClick={() => onOpenFuncionarioDetalhe(linha)}
          className="mt-2 flex min-h-[40px] w-full items-center justify-center rounded-xl text-xs font-bold text-fri-d4af37"
        >
          Ver cadastro do funcionário
        </button>
        </div>
        )}
      </div>
    );
  }

  return (
    <Card className="group gap-0 overflow-hidden rounded-3xl border border-fr-d4af37/20 bg-gradient-to-br from-fr-111111 via-fr-0b0b0b to-fr-060606 py-0 shadow-[0_18px_60px_rgba(0,0,0,0.32)] md:gap-6 md:py-6">
      <CardHeader className="border-b border-fr-d4af37/10 bg-gradient-to-r from-fr-d4af37/[0.055] via-transparent to-transparent px-4 py-4 md:px-6 md:py-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle className="text-base font-bold tracking-tight text-fri-f2d675 md:text-lg">
              {titulo}
              <span className="ml-2 text-xs font-semibold text-gray-500 md:hidden">{linhas.length}</span>
            </CardTitle>
            <CardDescription className="mt-1 text-xs text-gray-500 md:text-sm">
              {descricao}
            </CardDescription>
          </div>
          <button
            type="button"
            onClick={() => setModoTabelaCelular((atual) => !atual)}
            className="shrink-0 rounded-full border border-fr-d4af37/25 bg-fr-d4af37/[0.06] px-3 py-1.5 text-[11px] font-bold text-fri-f2d675 md:hidden"
          >
            {modoTabelaCelular ? "Cartões" : "Tabela"}
          </button>
          <div className="mt-1 hidden h-2 w-2 rounded-full bg-fr-d4af37 shadow-[0_0_18px_rgba(212,175,55,0.55)] md:block" />
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {!modoTabelaCelular && (
          <div className="space-y-2.5 p-2.5 md:hidden">
            {linhas.map((linha) => renderCartaoCelular(linha))}
          </div>
        )}
        <div className={`overflow-x-auto ${modoTabelaCelular ? "" : "hidden md:block"}`}>
          <table className={`w-full ${sem5Ativa ? "min-w-[2150px]" : "min-w-[1900px]"} text-sm`}>
            <thead>
              <tr className="border-b border-fr-d4af37/15 bg-fr-d4af37/[0.025] text-fri-d4af37">
                <th className="sticky left-0 z-20 bg-fr-0b0b0b p-3 text-left text-[11px] font-bold uppercase tracking-[0.08em]">Nome</th>
                <th className="p-3 text-left text-[11px] font-bold uppercase tracking-[0.06em]">Função</th>
                {temTransicaoNoQuadrante && (
                  <th className="p-3 text-left text-[11px] font-bold uppercase tracking-[0.06em] text-orange-300">
                    Transição
                  </th>
                )}
                {isSalarioFixo && (
  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Salário</th>
)}

                {!isSalarioFixo && !isRecepcao && !isPj && !isMensalUnico && !isConsultorMeta2 && !isGerente && (
                  <>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                      {(quadrante === "comissao_semanal" || isPjQuadrante) ? (
                        <button
                          type="button"
                          onClick={() => onOpenImportacaoSemana(1)}
                          className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                          title="Importar relatório da SEM1"
                        >
                          SEM1
                        </button>
                      ) : (
                        "SEM1"
                      )}
                    </th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">{isConsultor ? "Regra" : "%"}</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                      {(quadrante === "comissao_semanal" || isPjQuadrante) ? (
                        <button
                          type="button"
                          onClick={() => onOpenImportacaoSemana(2)}
                          className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                          title="Importar relatório da SEM2"
                        >
                          SEM2
                        </button>
                      ) : (
                        "SEM2"
                      )}
                    </th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">{isConsultor ? "Regra" : "%"}</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                      {(quadrante === "comissao_semanal" || isPjQuadrante) ? (
                        <button
                          type="button"
                          onClick={() => onOpenImportacaoSemana(3)}
                          className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                          title="Importar relatório da SEM3"
                        >
                          SEM3
                        </button>
                      ) : (
                        "SEM3"
                      )}
                    </th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">{isConsultor ? "Regra" : "%"}</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                      {(quadrante === "comissao_semanal" || isPjQuadrante) ? (
                        <button
                          type="button"
                          onClick={() => onOpenImportacaoSemana(4)}
                          className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                          title="Importar relatório da SEM4"
                        >
                          SEM4
                        </button>
                      ) : (
                        "SEM4"
                      )}
                    </th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">{isConsultor ? "Regra" : "%"}</th>
                    {sem5Ativa && (
                      <>
                        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                          {(quadrante === "comissao_semanal" || isPjQuadrante) ? (
                            <button
                              type="button"
                              onClick={() => onOpenImportacaoSemana(5)}
                              className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                              title="Importar relatório da SEM5"
                            >
                              SEM5
                            </button>
                          ) : (
                            "SEM5"
                          )}
                        </th>
                        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">{isConsultor ? "Regra" : "%"}</th>
                      </>
                    )}
                  </>
                )}
                

 
{isGerente && !isGerenteSaoJoseSemanal && (
  <>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Liquidez Venda</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% Venda</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Liquidez Loja</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% Loja</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Comissão</th>
  </>
)}

{isGerenteSaoJoseSemanal && (
  <>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">SEM1</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% SEM1</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">SEM2</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% SEM2</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">SEM3</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% SEM3</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">SEM4</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% SEM4</th>
    {sem5Ativa && (
      <>
        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">SEM5</th>
        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% SEM5</th>
      </>
    )}
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Liquidez Loja</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">% Loja</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Comissão</th>
  </>
)}
                 
                {isConsultorMeta2 && (
  <>
    {isConsultorGravataiPj && (
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Salário Fixo</th>
    )}
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Quant. Carro</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Regra</th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Carros</th>
    {isConsultorAci && (
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Premiação</th>
    )}
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Comissão</th>
    {isConsultorAci && (
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]" title="Total comissão - vale. Este é o valor que vai na folha de pagamento.">Lançar na folha</th>
    )}
    {isConsultorGravataiPj && (
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total</th>
    )}
  </>
)}

{!isSalarioFixo &&
  !isRecepcao &&
  !isPj &&
  isMensalUnico &&
  !isConsultorMeta2 &&
  !isGerente && (
    <>
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
        {quadrante === "comissao_mensal" && linhas[0]?.loja_id === 4 ? (
          <button
            type="button"
            onClick={() => onOpenImportacaoSemana(1)}
            className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
            title="Importar relatório mensal de VENDA/MECÂNICA"
          >
            Liquidez Venda
          </button>
        ) : (
          "Liquidez"
        )}
      </th>
      <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">%</th>
    </>
)}

                {isRecepcao && (
                  <>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Vendas fechadas</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Valor</th>
                    {recepcaoCompleta && (
                      <>
                        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Entradas</th>
                        <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Valor</th>
                      </>
                    )}
                  </>
                )}

                {isSupervisor && (
                  <>
                   <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Salário</th>
                   <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Liquidez</th>
                   <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total comissão</th>
                   <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total</th>
                 </>
                )}

                {isSupervisoraAci && (
                  <>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Salário Fixo</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Joinville</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Blumenau</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">São José</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Florianópolis</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Gravataí</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">São Leopoldo</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Carros</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Valor / Carro</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Comissão</th>
                    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total</th>
                  </>
                )}

                {!isSalarioFixo && !isRecepcao && !isPj && !isConsultorMeta2 && !isGerente && (
  <>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
      {isConsultor ? "Total Carros" : "Total Liquidez"}
    </th>
    <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Comissão</th>
  </>
)}

                {isRecepcao && <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Total Comissão</th>}

                {exibeUmPorcento && (
                  <th className="p-2 text-center">
                    {/* FOLHA_1PCT_HEADER_IMPORT_V1 */}
                    <button
                      type="button"
                      onClick={onOpenImportacaoUmPorcento}
                      className="group inline-flex min-w-[78px] flex-col items-center justify-center rounded-xl border border-fr-d4af37/25 bg-fr-d4af37/[0.055] px-3 py-2 transition hover:border-fr-d4af37/60 hover:bg-fr-d4af37/[0.12]"
                      title="Importar relatório mensal para preencher o 1% de todos os funcionários"
                    >
                      <span className="text-[12px] font-extrabold text-fri-f2d675">
                        1%
                      </span>

                      <span className="mt-0.5 text-[8px] font-extrabold uppercase tracking-[0.12em] text-fri-d4af37/65 group-hover:text-fri-f2d675">
                        Importar
                      </span>
                    </button>
                  </th>
                )}
                {!isConsultorAci && (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Premiação</th>
                )}
                <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                  <button
                    type="button"
                    onClick={onOpenConferenciaVales}
                    className="font-bold text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                    title="Conferir vales pelo WhatsApp"
                  >
                    Vale
                  </button>
                </th>
                {!isPjSalario && <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Aluguel</th>}
                {!isPj && !isPjSalario && <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">INSS</th>}
                {isPjQuadrante || isPjSalario ? (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                    Adiantamento
                  </th>
                ) : isSupervisoraAci ? (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Adiant.</th>
                ) : (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                    <button
                      type="button"
                      onClick={onOpenImportacaoAdiantamento}
                      className="inline-flex items-center gap-1 text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                      title="Importar PDF de adiantamento"
                    >
                      Adiant.
                      <span className="text-[10px] font-normal text-gray-400">PDF</span>
                    </button>
                  </th>
                )}
                {isPjSalario ? (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                    Holerite
                  </th>
                ) : isPjQuadrante ? (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em] text-fri-f2d675">
                    Pagamento PJ
                  </th>
                ) : !isPj && (
                  <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">
                    <button
                      type="button"
                      onClick={onOpenImportacaoHolerite}
                      className="inline-flex items-center gap-1 text-fri-d4af37 hover:text-fri-f2d675 hover:underline underline-offset-4"
                      title="Importar PDF da folha mensal"
                    >
                      Holerite
                      <span className="text-[10px] font-normal text-gray-400">PDF</span>
                    </button>
                  </th>
                )}
                <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Boleto</th>
                <th className="p-3 text-right text-[11px] font-bold uppercase tracking-[0.06em]">Observação</th>
              </tr>
            </thead>

            <tbody>
             {linhas.map((linha: LinhaComQuadrante) => (
                <tr
                  key={linha.id}
                  className={`border-b transition-colors duration-200 ${
                    boletoBloqueadoLinha(linha)
                      ? "border-red-500/25 bg-red-950/30 hover:bg-red-950/40"
                      : "border-white/[0.045] hover:bg-fr-d4af37/[0.028]"
                  }`}
                >
                  <td
                    className={`sticky left-0 z-10 min-w-[260px] p-3 font-semibold text-white ${
                      boletoBloqueadoLinha(linha)
                        ? "bg-fr-2a0909"
                        : "bg-fr-0b0b0b"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenFuncionarioDetalhe(linha)}
                      className="text-left font-semibold text-white transition-colors hover:text-fri-f2d675 hover:underline underline-offset-4"
                      title="Ver dados do funcionário"
                    >
                      {linha.nome}
                    </button>
                    {temMudancaFuncaoNoMes(linha) && (
                      <span
                        className="ml-2 inline-flex items-center rounded-full border border-orange-400/30 bg-orange-500/10 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-[0.08em] text-orange-300"
                        title="Este funcionário exerceu funções diferentes dentro desta competência"
                      >
                        Mudança de função
                      </span>
                    )}
                  </td>
                  <td className="p-2 text-gray-300">
                    {isSupervisoraAci ? (
                      "Supervisora de Consultor de Vendas - PJ"
                    ) : temMudancaFuncaoNoMes(linha) ? (
                      <div className="flex flex-col items-start gap-1">
                        <span className="font-semibold text-fri-f2d675">
                          {getDescricaoFuncaoNoMes(linha)}
                        </span>
                        <span className="rounded-full border border-orange-400/30 bg-orange-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.08em] text-orange-300">
                          mudança no mês
                        </span>
                      </div>
                    ) : (
                      getDescricaoFuncaoNoMes(linha)
                    )}
                  </td>

                  {temTransicaoNoQuadrante && (
                    <td className="min-w-[190px] p-2">
                      {linha.trocaFuncaoMes ? (
                        <button
                          type="button"
                          onClick={() => onOpenTransicaoFuncao(linha)}
                          className="w-full rounded-xl border border-orange-400/35 bg-orange-500/[0.08] px-3 py-2 text-left transition hover:border-orange-300/60 hover:bg-orange-500/[0.12]"
                          title="Ver e ajustar a transição de função desta competência"
                        >
                          <span className="block text-[10px] font-extrabold uppercase tracking-[0.08em] text-orange-300">
                            {formatarDataBR(linha.trocaFuncaoMes.dataMudanca)}
                          </span>
                          <span className="mt-1 block text-xs font-semibold text-white">
                            {labelFuncaoFuncionario(linha.trocaFuncaoMes.funcaoAnterior, linha.loja_id)} → {labelFuncaoFuncionario(linha.trocaFuncaoMes.funcaoNova, linha.loja_id)}
                          </span>
                          {linha.trocaFuncaoMes.funcaoAnterior === "recepcionista" && (
                            <span className="mt-1 block text-[10px] text-fri-f2d675">
                              Recepção: R$ {money(Number(linha.comissaoFuncaoAnterior || 0))}
                            </span>
                          )}
                        </button>
                      ) : (
                        <span className="text-gray-700">—</span>
                      )}
                    </td>
                  )}
                  {isSalarioFixo && (
  <td className="p-2">
    {renderEditButton(
      linha,
      "sem1",
      "Salário",
      "money"
    )}
  </td>
)}

                  {!isSalarioFixo && !isRecepcao && !isPj && !isMensalUnico && !isConsultorMeta2 && !isGerente && (
                    <>
                      <td className="p-2">
                        {isConsultor
                          ? renderEditButton(linha, "sem1", "Quantidade SEM1", "number")
                          : renderEditButton(linha, "sem1", "Liquidez SEM1", "money")}
                      </td>
                      <td className="p-2 text-right">{renderRegraButton(linha, 1)}</td>

                      <td className="p-2">
                        {isConsultor
                          ? renderEditButton(linha, "sem2", "Quantidade SEM2", "number")
                          : renderEditButton(linha, "sem2", "Liquidez SEM2", "money")}
                      
                      </td>
                      <td className="p-2 text-right">{renderRegraButton(linha, 2)}</td>

                      <td className="p-2">
                        {isConsultor
                          ? renderEditButton(linha, "sem3", "Quantidade SEM3", "number")
                          : renderEditButton(linha, "sem3", "Liquidez SEM3", "money")}
                      </td>
                      <td className="p-2 text-right">{renderRegraButton(linha, 3)}</td>

                      <td className="p-2">
                        {isConsultor
                          ? renderEditButton(linha, "sem4", "Quantidade SEM4", "number")
                          : renderEditButton(linha, "sem4", "Liquidez SEM4", "money")}
                      </td>
                      <td className="p-2 text-right">{renderRegraButton(linha, 4)}</td>
                      {sem5Ativa && (
                        <>
                          <td className="p-2">
                            {isConsultor
                              ? renderEditButton(linha, "sem5Extra" as any, "Quantidade SEM5", "number")
                              : renderEditButton(linha, "sem5Extra" as any, "Liquidez SEM5", "money")}
                          </td>
                          <td className="p-2 text-right">{renderRegraButton(linha, 5)}</td>
                        </>
                      )}
                    </>
                  )}

                  {!isSalarioFixo && !isRecepcao && !isPj && isMensalUnico && !isConsultorMeta2 && !isGerente && (
  <>
    <td className="p-2">
      {renderEditButton(
        linha,
        "sem1",
        "Liquidez do mês",
        "money"
      )}
    </td>

    <td className="p-2 text-right">
  {renderRegraButton(linha, 1)}
</td>
  </>
)}

{isConsultorMeta2 && (
  <>
    {isConsultorGravataiPj && (
      <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
        R$ {money(CONSULTOR_GRAVATAI_SALARIO_FIXO_PJ)}
      </td>
    )}

    <td className="p-2">
      {renderEditButton(
        linha,
        "sem1",
        "Quant. Carro",
        "number"
      )}
    </td>

    <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
      <button
        type="button"
        onClick={() => onOpenRegraSemanaEditor(linha, 1)}
        className="text-yellow-300 font-semibold whitespace-nowrap hover:underline underline-offset-4 cursor-pointer"
        title="Clique para visualizar a meta do consultor"
      >
        {getRegraConsultorTexto(linha, Number(linha.sem1 || 0))}
      </button>
    </td>

    <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
      {Number(linha.sem1 || 0).toLocaleString("pt-BR")}
    </td>

    {isConsultorAci && (
      <td className="p-2">
        <button
          type="button"
          onClick={() => onOpenPremioEditor(linha)}
          className={`w-full flex items-center justify-end whitespace-nowrap rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold shadow-inner shadow-black/30 transition-all hover:border-fr-d4af37/45 hover:bg-fr-d4af37/[0.045] ${
            Number(linha.premiacao || 0) > 0 ? "text-green-400" : "text-white"
          }`}
        >
          R$ {money(Number(linha.premiacao || 0))}
        </button>
      </td>
    )}

    <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
      R$ {money(
        Number(linha.totalComissao || 0) +
        (isConsultorAci ? Number(linha.premiacao || 0) : 0)
      )}
    </td>

    {isConsultorAci && (
      <td className="p-2 text-right font-black whitespace-nowrap">
        {consultorAciRecebePorFora(linha.nome) ? (
          <span className="text-gray-500 text-xs font-bold" title="Recebe tudo por fora: o valor vai no boleto (descontando o vale).">Tudo no boleto</span>
        ) : (
          <span className={valorLancarFolhaAci(linha) < 0 ? "text-red-400" : "text-green-400"}>R$ {money(valorLancarFolhaAci(linha))}</span>
        )}
      </td>
    )}

    {isConsultorGravataiPj && (
      <td className="p-2 text-right text-green-400 font-bold whitespace-nowrap">
        R$ {money(CONSULTOR_GRAVATAI_SALARIO_FIXO_PJ + Number(linha.totalComissao || 0))}
      </td>
    )}
  </>
)}

{isGerente && !isGerenteSaoJoseSemanal && (
  <>
    <td className="p-2">
      {renderEditButton(
        linha,
        "sem1",
        "Liquidez Venda",
        "money"
      )}
    </td>

    <td className="p-2 text-right text-yellow-300 font-semibold">
      {renderRegraButton(linha, 1)}
    </td>

    <td className="p-2">
      {renderEditButton(
        linha,
        "sem2",
        "Liquidez Loja",
        "money"
      )}
    </td>

    <td className="p-2 text-right text-yellow-300 font-semibold">
      {renderRegraButton(linha, 2)}
    </td>
    <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
  R$ {money(linha.totalComissao)}
</td>

  </>
)}

{isGerenteSaoJoseSemanal && (
  <>
    <td className="p-2">{renderEditButton(linha, "sem1", "Liquidez SEM1", "money")}</td>
    <td className="p-2 text-right">{renderRegraButton(linha, 1)}</td>

    <td className="p-2">{renderEditButton(linha, "sem2", "Liquidez SEM2", "money")}</td>
    <td className="p-2 text-right">{renderRegraButton(linha, 2)}</td>

    <td className="p-2">{renderEditButton(linha, "sem3", "Liquidez SEM3", "money")}</td>
    <td className="p-2 text-right">{renderRegraButton(linha, 3)}</td>

    <td className="p-2">{renderEditButton(linha, "sem4", "Liquidez SEM4", "money")}</td>
    <td className="p-2 text-right">{renderRegraButton(linha, 4)}</td>

    {sem5Ativa && (
      <>
        <td className="p-2">{renderEditButton(linha, "sem5Extra" as any, "Liquidez SEM5", "money")}</td>
        <td className="p-2 text-right">{renderRegraButton(linha, 5)}</td>
      </>
    )}

    <td className="p-2">
      <button
  type="button"
  onClick={() =>
    onOpenCellEditor(
      linha,
      "sem5" as any,
      "Liquidez Loja",
      "money"
    )
  }
  className="w-full flex items-center justify-end whitespace-nowrap rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold text-white shadow-inner shadow-black/30 transition-all hover:border-fr-d4af37/45 hover:bg-fr-d4af37/[0.045]"
>
  R$ {money(Number((linha as any).liquidezLojaGerente || 0))}
</button>
    </td>

    <td className="p-2 text-right">
  <button
    type="button"
    onClick={() => onOpenRegraSemanaEditor(linha, 5)}
    className="text-yellow-300 font-semibold hover:underline underline-offset-4"
  >
    {Number((linha as any).percLojaGerente || 0).toFixed(2)}%
  </button>
</td>

    <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
      R$ {money(linha.totalComissao)}
    </td>
  </>
)}
                  {isRecepcao && (
                    <>
                      <td className="p-2">
                        {renderEditButton(linha, "sem1", "Vendas fechadas", "number")}
                      </td>
                      <td className="p-2 text-right">{renderRegraButton(linha, 1)}</td>

                      {recepcaoCompleta && (
                        <>
                          <td className="p-2">
                            {renderEditButton(linha, "sem2", "Entradas", "number")}
                          </td>
                          <td className="p-2 text-right">{renderRegraButton(linha, 2)}</td>
                        </>
                      )}
                    </>
                  )}

                  {isSupervisor && (
                    <>
                      <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
                        R$ {money(getSalarioFixoSupervisor())}
                      </td>

                      <td className="p-2">
                        {renderEditButton(linha, "sem1", "Liquidez", "money")}
                       </td>

                      <td className="p-2 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenRegraSemanaEditor(linha, 1)}
                          className="whitespace-nowrap text-yellow-300 font-semibold hover:underline underline-offset-4"
                        >
                          R$ {money(linha.totalComissao)}
                        </button>
                      </td>

                      <td className="p-2 text-right">
                        <span className="whitespace-nowrap text-green-400 font-bold">
                          R$ {money(getSalarioFixoSupervisor() + linha.totalComissao)}
                        </span>
                      </td>
                  </>
                 )}

                  {isSupervisoraAci && (() => {
                    const calculoAci = calcularSupervisoraAci({
                      joinville: Number(linha.sem1 || 0),
                      blumenau: Number(linha.sem2 || 0),
                      saoJose: Number(linha.sem3 || 0),
                      florianopolis: Number(linha.sem4 || 0),
                      gravatai: Number((linha as any).sem5 || 0),
                      saoLeopoldo: Number((linha as any).sem6 || 0),
                    });

                    return (
                      <>
                        <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
                          R$ {money(ACI_SUPERVISORA_SALARIO_FIXO)}
                        </td>

                        <td className="p-2">{renderEditButton(linha, "sem1", "Carros Joinville", "number")}</td>
                        <td className="p-2">{renderEditButton(linha, "sem2", "Carros Blumenau", "number")}</td>
                        <td className="p-2">{renderEditButton(linha, "sem3", "Carros São José", "number")}</td>
                        <td className="p-2">{renderEditButton(linha, "sem4", "Carros Florianópolis", "number")}</td>
                        <td className="p-2">
                          {renderEditButton(linha, "sem5" as keyof FolhaMensal, "Carros Gravataí", "number")}
                        </td>
                        <td className="p-2">
                          {renderEditButton(linha, "sem6" as keyof FolhaMensal, "Carros São Leopoldo", "number")}
                        </td>

                        <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
                          {calculoAci.totalCarros.toLocaleString("pt-BR")}
                        </td>
                        <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
                          R$ {money(calculoAci.valorPorCarro)}
                        </td>
                        <td className="p-2 text-right">
                          <button
                            type="button"
                            onClick={() => onOpenRegraSemanaEditor(linha, 1)}
                            className="whitespace-nowrap text-yellow-300 font-semibold hover:underline underline-offset-4"
                            title="Ver regra da comissão"
                          >
                            R$ {money(calculoAci.comissao)}
                          </button>
                        </td>
                        <td className="p-2 text-right text-green-400 font-bold whitespace-nowrap">
                          R$ {money(calculoAci.totalComFixo)}
                        </td>
                      </>
                    );
                  })()}

                  {!isSalarioFixo && !isRecepcao && !isPj && !isConsultorMeta2 && !isGerente && (
                    <>
                      <td className="p-2 text-right text-white font-semibold whitespace-nowrap">
                        {isConsultor
                          ? linha.totalLiquidez.toLocaleString("pt-BR")
                          : `R$ ${money(linha.totalLiquidez)}`}
                      </td>

                      <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
                        <div className="flex flex-col items-end gap-1">
                          <span>
                            R$ {money(linha.totalComissao)}
                          </span>

                          {/* PJ_GERENTE_MANTEM_LIQUIDEZ_LOJA_V1 */}
                          {isPjQuadrante &&
                            String(linha.funcao || "")
                              .trim()
                              .toLowerCase() === "gerente" &&
                            [3, 6, 7].includes(
                              Number(linha.loja_id)
                            ) && (
                              <div className="mt-1 flex flex-col items-end gap-1 rounded-lg border border-fr-d4af37/20 bg-fr-d4af37/[0.04] px-2 py-1.5 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenCellEditor(
                                      linha,
                                      "sem5" as any,
                                      "Liquidez Loja",
                                      "money"
                                    )
                                  }
                                  className="whitespace-nowrap text-white hover:text-fri-f2d675 hover:underline underline-offset-4"
                                  title="Editar Liquidez Loja"
                                >
                                  Loja: R$ {money(
                                    Number(
                                      (linha as any)
                                        .liquidezLojaGerente || 0
                                    )
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenRegraSemanaEditor(
                                      linha,
                                      5
                                    )
                                  }
                                  className="whitespace-nowrap text-fri-f2d675 hover:underline underline-offset-4"
                                  title="Ver regra da comissão da loja"
                                >
                                  % Loja: {Number(
                                    (linha as any)
                                      .percLojaGerente || 0
                                  ).toFixed(2)}%
                                </button>

                                <span className="whitespace-nowrap text-green-400">
                                  Comissão Loja: R$ {money(
                                    Number(
                                      (linha as any)
                                        .comLojaGerente || 0
                                    )
                                  )}
                                </span>
                              </div>
                            )}
                        </div>
                      </td>
                    </>
                  )}

                  {isRecepcao &&(
                    <td className="p-2 text-right text-yellow-300 font-semibold whitespace-nowrap">
                      R$ {money(linha.totalComissao)}
                    </td>
                  )}

                  {exibeUmPorcento && (
                    <td className="p-2">
                      {[
                        "gerente",
                        "vendedor",
                        "mecanico",
                        "alinhador",
                      ].includes(
                        String(
                          linha.funcao || ""
                        )
                      ) ? (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenUmPorcentoEditor(
                              linha
                            )
                          }
                          className="w-full min-h-[42px] whitespace-nowrap rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.045] px-3 py-2 text-right font-bold text-fri-f2d675 transition hover:border-fr-d4af37/50 hover:bg-fr-d4af37/[0.08]"
                          title="Informar a liquidez mensal usada somente para o cálculo informativo de 1%"
                        >
                          R$ {money(
                            Number(
                              umPorcentoByFuncionario[
                                Number(
                                  linha.funcionarioId
                                )
                              ] || 0
                            ) * 0.01
                          )}
                        </button>
                      ) : (
                        <span className="block text-right text-gray-700">
                          —
                        </span>
                      )}
                    </td>
                  )}

                  {!isConsultorAci && (
                    <td className="p-2">
                      <button
                        type="button"
                        onClick={() => onOpenPremioEditor(linha)}
                        className={`w-full flex items-center justify-end whitespace-nowrap rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold shadow-inner shadow-black/30 transition-all hover:border-fr-d4af37/45 hover:bg-fr-d4af37/[0.045] ${
                         (
    linha.premiacao +
    (((linha as any).detalhesGrupo || []).reduce(
      (acc: number, item: any) => acc + Number(item.valor || 0),
      0
    ))
  ) > 0
                        }`}
                      >
                        R$ {money(
    linha.premiacao +
    (((linha as any).detalhesGrupo || []).reduce(
      (acc: number, item: any) => acc + Number(item.valor || 0),
      0
    ))
  )}
                      </button>
                    </td>
                  )}

                  <td className="p-2">
                    <button
                      type="button"
                      onClick={() => onOpenValeEditor(linha)}
                      className={`w-full flex items-center justify-end whitespace-nowrap rounded-xl border border-white/[0.07] bg-fr-101010 px-3 py-2 font-bold shadow-inner shadow-black/30 transition-all hover:border-fr-d4af37/45 hover:bg-fr-d4af37/[0.045] ${
                        linha.vale > 0 ? "text-red-400" : "text-white"
                      }`}
                    >
                      R$ {money(linha.vale)}
                    </button>
                  </td>

                  {!isPjSalario && (
                    <td className="p-2">
                      {renderEditButton(linha, "aluguel", "Aluguel", "money")}
                    </td>
                  )}

                  {!isPj && !isPjSalario && (
                    <td className="p-2">
                      {pjFuncionarioIds.has(
                        Number(linha.funcionarioId)
                      )
                        ? (
                          <span className="block rounded-xl border border-white/[0.05] bg-fr-0d0d0d px-3 py-2 text-right text-gray-600">
                            —
                          </span>
                        )
                        : renderEditButton(
                            linha,
                            "inss",
                            "INSS",
                            "money"
                          )}
                    </td>
                  )}

                  <td className="p-2">
                    {renderEditButton(linha, "adiant", "Adiantamento", "money")}
                  </td>

                  {!isPj && (
                    <td className="p-2">
                      {renderEditButton(
                        linha,
                        "holerite",
                        pjFuncionarioIds.has(
                          Number(
                            linha.funcionarioId
                          )
                        ) && !isPjSalario
                          ? "Pagamento PJ"
                          : "Holerite",
                        "money"
                      )}
                    </td>
                  )}

                  <td className="p-2 text-right font-bold whitespace-nowrap min-w-[120px]">
  {linha.boleto < 0 ? (
    <button
      type="button"
      onClick={() => onOpenNegativoEditor(linha)}
      className="text-red-500 hover:text-red-400 underline underline-offset-4 whitespace-nowrap"
    >
      R$ {money(linha.boleto)}
    </button>
  ) : (
    <span className="text-green-400 whitespace-nowrap">
      R$ {money(linha.boleto)}
    </span>
  )}
</td>

                  <td className="p-2 text-center">
                    <button
                      type="button"
                      onClick={() => onOpenObsEditor(linha)}
                      className={
                        observacoesPublicasLinha(linha).length > 0
                          ? "rounded-md bg-red-600 px-3 py-2 font-bold text-white hover:bg-red-500"
                          : "rounded-md border border-fr-d4af37/15 bg-fr-111111 px-3 py-2 text-white hover:border-fr-d4af37/45"
                      }
                    >
                      {observacoesPublicasLinha(linha).length > 0 ? "OBS" : "—"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>

      <Dialog
        open={!!semanaMistaDetalhe}
        onOpenChange={(open) => {
          if (!open) fecharSemanaMistaDetalhe();
        }}
      >
        <DialogContent className="border border-orange-400/30 bg-fr-090909 text-white sm:max-w-lg">
          {semanaMistaDetalhe && (() => {
            const { linha, semana } = semanaMistaDetalhe;
            const composicao = getComposicaoSemana(linha, semana);
            const totalLiquidez = composicao.reduce(
              (acc, item) => acc + Number(item.liquidez || 0),
              0
            );
            const totalComissao = composicao.reduce(
              (acc, item) => acc + Number(item.comissao || 0),
              0
            );

            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-fri-f2d675">
                    SEM{semana} — Detalhamento por função
                  </DialogTitle>
                  <DialogDescription className="text-gray-400">
                    {linha.nome} trabalhou em mais de uma função nesta semana. Cada parte é calculada pela regra correspondente.
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-3">
                  {composicao.map((item, index) => (
                    <div
                      key={`${item.funcao}-${index}`}
                      className={`rounded-xl border p-4 ${
                        item.funcao === "mecanico"
                          ? "border-orange-400/35 bg-orange-500/[0.07]"
                          : "border-fr-d4af37/35 bg-fr-d4af37/[0.06]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-bold uppercase tracking-wide text-white">
                          {labelFuncaoSemana(item.funcao)}
                        </span>
                        <span className="font-bold text-green-400">
                          R$ {money(item.liquidez)}
                        </span>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                        <div>
                          <p className="text-gray-500">% aplicado</p>
                          <Input
                            key={`${item.funcao}-${index}-${Number(item.percentual || 0).toFixed(2)}`}
                            type="number"
                            step="0.01"
                            defaultValue={Number(item.percentual || 0)}
                            className="mt-1 h-9 w-28 border-yellow-500/30 bg-black text-right font-semibold text-yellow-300"
                            title="Altere o percentual se necessário. Deixe vazio para voltar à regra automática."
                            onBlur={async (e) => {
                              const valorDigitado = e.target.value.trim();
                              const valor = valorDigitado === "" ? null : Number(valorDigitado);

                              if (valor !== null && (!Number.isFinite(valor) || valor < 0)) {
                                e.target.value = String(Number(item.percentual || 0));
                                return;
                              }

                              const linhaAtualizada = await onUpdateComposicaoSemanaPercentual(
                                linha,
                                semana,
                                item.funcao,
                                valor
                              );

                              // Se o usuário clicou em Fechar enquanto o onBlur estava salvando,
                              // não reabra o modal quando a mutation terminar.
                              if (linhaAtualizada && semanaMistaAbertaRef.current) {
                                setSemanaMistaDetalhe({
                                  linha: linhaAtualizada,
                                  semana,
                                });
                              }
                            }}
                          />
                          <p className="mt-1 text-[10px] text-gray-600">
                            vazio = regra automática
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-gray-500">Comissão</p>
                          <p className="font-semibold text-fri-f2d675">
                            R$ {money(item.comissao)}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border border-fr-d4af37/25 bg-fr-d4af37/[0.055] p-4">
                  <div className="flex justify-between gap-4 text-sm">
                    <span className="text-gray-400">Liquidez total da semana</span>
                    <strong className="text-white">R$ {money(totalLiquidez)}</strong>
                  </div>
                  <div className="mt-2 flex justify-between gap-4">
                    <span className="font-semibold text-gray-300">Comissão total da semana</span>
                    <strong className="text-fri-f2d675">R$ {money(totalComissao)}</strong>
                  </div>
                </div>

                <DialogFooter>
                  <Button
                    type="button"
                    className="bg-fr-d4af37 text-black hover:bg-fr-f2d675"
                    onMouseDown={() => {
                      // onMouseDown acontece antes do blur do input.
                      semanaMistaAbertaRef.current = false;
                    }}
                    onClick={fecharSemanaMistaDetalhe}
                  >
                    Fechar
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export default function FolhaPagamento() {
  const [, setLocation] = useLocation();
  const itensModulos = useItensModulos();

  const meQuery = trpc.auth.me.useQuery(undefined, {
    retry: false,
  });

  // Voltando do cadastro de funcionários: reabre a mesma loja, mês e posição da tela.
  const [retornoFolha] = useState(() => lerRetornoFolha());
  const [selectedLoja, setSelectedLoja] = useState(() => retornoFolha?.lojaId || "1");
  const [ano, setAno] = useState(() => Number(retornoFolha?.ano || 2026));
  const [mes, setMes] = useState(() => Number(retornoFolha?.mes || new Date().getMonth() + 1));
  lojaFolhaAberta = selectedLoja;

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.removeItem(FOLHA_RETORNO_STORAGE_KEY);
    } catch {
      // ignora
    }
    const alvo = Number(retornoFolha?.scrollY || 0);
    if (!alvo) return;
    // Espera a tabela carregar para conseguir rolar até onde estava.
    let tentativas = 0;
    const timer = window.setInterval(() => {
      tentativas += 1;
      const alturaMax = document.documentElement.scrollHeight - window.innerHeight;
      if (alturaMax >= alvo - 20 || tentativas > 40) {
        window.scrollTo(0, Math.min(alvo, Math.max(0, alturaMax)));
        window.clearInterval(timer);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, []);
  // As regras que mudam em um mês (ex.: alinhador de Gravataí a partir de 10/2026) usam esta competência.
  definirCompetenciaFolha(ano, mes);
  const [folhas, setFolhas] = useState<FolhaMensal[]>([]);
  const [folhaFiltros, setFolhaFiltros] = useState({
  inss: true,
  adiant: true,
  holerite: true,
  });

  const [cellEditor, setCellEditor] = useState<CellEditorState>({
    open: false,
    funcionarioId: null,
    campo: null,
    label: "",
    mode: "money",
    value: "",
  });

  const [premioEditor, setPremioEditor] = useState<PremioEditorState>({
    open: false,
    funcionarioId: null,
    descricao: "",
    valor: "",
  });

  const [obsEditor, setObsEditor] = useState<ObsEditorState>({
    open: false,
    funcionarioId: null,
    novaObs: "",
  });

  const [valeEditor, setValeEditor] = useState<ValeEditorState>({
    open: false,
    funcionarioId: null,
    descricao: "",
    valor: "",
    parcelas: "1",
    dataVale: dataValePadrao(ano, mes),
    repasseFranklyn: false,
  });

  const [repasseFranklynOpen, setRepasseFranklynOpen] = useState(false);
  const [conferenciaVale, setConferenciaVale] = useState<ConferenciaValeState>(() => conferenciaValeInicial());
  const [valeConferenciaRetornoId, setValeConferenciaRetornoId] = useState<string | null>(null);
  const [identificacaoValeConferencia, setIdentificacaoValeConferencia] =
    useState<IdentificacaoValeConferenciaState>({
      open: false,
      itemId: null,
      funcionarioId: "",
      busca: "",
    });

  const [negativoEditor, setNegativoEditor] = useState<NegativoEditorState>({
    open: false,
    linha: null,
  });

  const [regraSemanaEditor, setRegraSemanaEditor] = useState<RegraSemanaEditorState>({
    open: false,
    linha: null,
    semana: null,
  });

  const [transicaoFuncaoEditor, setTransicaoFuncaoEditor] =
    useState<TransicaoFuncaoEditorState>({
      open: false,
      linha: null,
      quantidadeAnterior1: "",
      quantidadeAnterior2: "",
      valorFixoAnterior: "",
      corrigindoData: false,
      novaDataMudanca: "",
    });


  const [importacaoSemana, setImportacaoSemana] = useState<ImportacaoSemanaState>(
    { ...criarImportacaoInicial(1), open: false }
  );
  const [importacaoRestaurada, setImportacaoRestaurada] = useState(false);

  const [importacaoAdiantamento, setImportacaoAdiantamento] =
    useState<ImportacaoAdiantamentoState>({
      ...criarImportacaoAdiantamentoInicial(),
      open: false,
    });
  const [importacaoAdiantamentoRestaurada, setImportacaoAdiantamentoRestaurada] =
    useState(false);

  const [importacaoHolerite, setImportacaoHolerite] =
    useState<ImportacaoHoleriteState>({
      ...criarImportacaoHoleriteInicial(),
      open: false,
    });
  const [importacaoHoleriteRestaurada, setImportacaoHoleriteRestaurada] =
    useState(false);

  const [limpandoSemana, setLimpandoSemana] = useState(false);
  const [limpandoAdiantamento, setLimpandoAdiantamento] = useState(false);
  const [limpandoHolerite, setLimpandoHolerite] = useState(false);

  const [reabrirMesOpen, setReabrirMesOpen] = useState(false);
  const [senhaReabertura, setSenhaReabertura] = useState("");
  const [erroFechamento, setErroFechamento] = useState("");
  const [bloqueioAvisoOpen, setBloqueioAvisoOpen] = useState(false);

  const [funcionarioDetalheId, setFuncionarioDetalheId] = useState<number | null>(null);
  const [editandoFuncionarioDetalhe, setEditandoFuncionarioDetalhe] = useState(false);
  const [tentouSalvarFuncionarioDetalhe, setTentouSalvarFuncionarioDetalhe] = useState(false);
  const [funcionarioEdicaoForm, setFuncionarioEdicaoForm] =
    useState<FormEdicaoFuncionario>(criarFormEdicaoFuncionarioVazio());

  const lojaId = parseInt(selectedLoja, 10);

  const fechamentoQuery = trpc.folhaFechamento.getStatus.useQuery(
    { lojaId, ano, mes },
    {
      enabled: !!lojaId && !!ano && !!mes,
      retry: false,
      refetchInterval: 5000,
      refetchOnWindowFocus: true,
    }
  );

  const mesFechado = Boolean(fechamentoQuery.data?.fechado);
  const podeGerenciarFechamento = ["admin", "gestor"].includes(
    String(meQuery.data?.role || "")
  );

  const fecharMesMutation = trpc.folhaFechamento.fechar.useMutation({
    onSuccess: () => {
      setErroFechamento("");
      void fechamentoQuery.refetch();
    },
  });

  const reabrirMesMutation = trpc.folhaFechamento.reabrir.useMutation({
    onSuccess: () => {
      setErroFechamento("");
      setSenhaReabertura("");
      setReabrirMesOpen(false);
      void fechamentoQuery.refetch();
    },
  });

  const funcionariosQuery = trpc.funcionarios.listByLoja.useQuery(   
  { lojaId },
  {
    enabled: !!lojaId,
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  }
);

const trocasFuncaoQuery = trpc.funcionarios.trocasByLojaCompetencia.useQuery(
  { lojaId, ano, mes },
  {
    enabled: !!lojaId && !!ano && !!mes,
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  }
);

const updateFuncionarioDetalheMutation = trpc.funcionarios.update.useMutation({
  onSuccess: async () => {
    await funcionariosQuery.refetch();
    setEditandoFuncionarioDetalhe(false);
    setTentouSalvarFuncionarioDetalhe(false);
  },
});

const folhaBaseQuery = trpc.folhaPagamento.getBaseByLojaAnoMes.useQuery(
  { lojaId, ano, mes },
  {
    enabled: !!lojaId,
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  }
);

const sem5StatusQuery = trpc.folhaPagamento.getSem5Status.useQuery(
  { lojaId, ano, mes },
  {
    enabled: !!lojaId && !!ano && !!mes,
    retry: false,
    refetchOnWindowFocus: true,
  }
);
const sem5Ativa = Boolean(sem5StatusQuery.data?.ativa);

const usuarioLogado = meQuery.data?.name || meQuery.data?.email || "Usuário";

const upsertFolhaBaseMutation = trpc.folhaPagamento.upsertBaseItem.useMutation({
  onSuccess: () => {
    void folhaBaseQuery.refetch();
  },
});

const ativarSem5Mutation = trpc.folhaPagamento.ativarSem5.useMutation({
  onSuccess: () => {
    void sem5StatusQuery.refetch();
  },
});

const desativarSem5Mutation = trpc.folhaPagamento.desativarSem5.useMutation({
  onSuccess: () => {
    void sem5StatusQuery.refetch();
    void folhaBaseQuery.refetch();
  },
});


const upsertTransicaoFuncaoMutation =
  trpc.folhaPagamento.upsertTransicaoFuncao.useMutation({
    onSuccess: () => {
      void trocasFuncaoQuery.refetch();
    },
  });

const corrigirDataTrocaMutation = trpc.funcionarios.corrigirDataTroca.useMutation({
  onSuccess: () => {
    void trocasFuncaoQuery.refetch();
  },
});

const importFolhaBaseMutation = trpc.folhaPagamento.upsertBaseItem.useMutation();
const importDescontoMutation = trpc.folhaExtras.saveDesconto.useMutation();

const folhaExtrasQuery = trpc.folhaExtras.getByLojaAnoMes.useQuery(
  { lojaId, ano, mes },
  {
    enabled: !!lojaId,
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  }
);

  // FOLHA_PJ_1PCT_V1 — dados informativos de 1% e identificação dos PJs
  const umPorcentoQuery =
    trpc.folhaExtras.getUmPorcento.useQuery(
      {
        lojaId: Number(lojaId),
        ano: Number(ano),
        mes: Number(mes),
      },
      {
        enabled: Boolean(
          lojaId &&
          ano &&
          mes
        ),
        retry: false,
      }
    );

  const saveUmPorcentoMutation =
    trpc.folhaExtras.saveUmPorcento.useMutation({
      onSuccess: async () => {
        await umPorcentoQuery.refetch();
      },
    });

  const umPorcentoByFuncionario =
    useMemo(() => {
      const mapa: Record<number, number> = {};

      for (
        const item of (
          (umPorcentoQuery.data ?? []) as any[]
        )
      ) {
        mapa[Number(item.funcionarioId)] =
          Number(item.liquidezBase || 0);
      }

      return mapa;
    }, [umPorcentoQuery.data]);

  const pjFuncionarioIds =
    useMemo(() => {
      return new Set<number>(
        ((((funcionariosQuery.data ?? []) as any[]))
          .filter(
            (item: any) =>
              Boolean(
                Number(
                  item?.isPj || 0
                )
              )
          )
          .map(
            (item: any) =>
              Number(item.id)
          )
          .filter(
            (id: number) =>
              Number.isFinite(id) &&
              id > 0
          ))
      );
    }, [funcionariosQuery.data]);

  // FOLHA_PJ_1PCT_V1
  // Atualiza a lista de funcionários PJ da loja antes dos cálculos.
  FOLHA_PJ_CHAVES_V1.clear();

  for (
    const funcionarioPjV1 of (
      ((funcionariosQuery.data ?? []) as any[])
    )
  ) {
    if (
      !Boolean(
        Number(
          funcionarioPjV1?.isPj || 0
        )
      )
    ) {
      continue;
    }

    FOLHA_PJ_CHAVES_V1.add(
      normalizarChavePjV1(
        Number(
          funcionarioPjV1?.lojaId ||
          lojaId
        ),
        funcionarioPjV1?.nome
      )
    );
  }

  const [
    umPorcentoEditor,
    setUmPorcentoEditor,
  ] = useState({
    open: false,
    funcionarioId: null as number | null,
    funcionarioNome: "",
    liquidezBase: "",
  });

  // FOLHA_1PCT_IMPORT_XLSX_V1
  const [
    umPorcentoImportacao,
    setUmPorcentoImportacao,
  ] = useState({
    carregando: false,
    arquivoNome: "",
    mensagem: "",
    erro: "",
  });

const repassesFranklynQuery = trpc.folhaExtras.getRepassesFranklyn.useQuery(
  { ano, mes },
  {
    enabled: !!ano && !!mes,
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: true,
  }
);

const resumoSupervisorQuery =
  trpc.folhaPagamento.getResumoSupervisorMensal.useQuery(
    { ano, mes },
    {
      enabled: !!ano && !!mes,
      retry: false,
      refetchInterval: 5000,
      refetchOnWindowFocus: true,
    }
  );

const addPremiacaoMutation = trpc.folhaExtras.addPremiacao.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
  },
});

const removePremiacaoMutation = trpc.folhaExtras.removePremiacao.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
  },
});

const addObservacaoMutation = trpc.folhaExtras.addObservacao.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
  },
});

const removeObservacaoMutation = trpc.folhaExtras.removeObservacao.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
  },
});

const saveDescontoMutation = trpc.folhaExtras.saveDesconto.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
    void folhaBaseQuery.refetch();
  },
});

const addValesMutation = trpc.folhaExtras.addVales.useMutation({
  onSuccess: () => {
    void folhaExtrasQuery.refetch();
    void repassesFranklynQuery.refetch();
  },
});

const setRepasseFranklynPagoMutation =
  trpc.folhaExtras.setRepasseFranklynPago.useMutation({
    onSuccess: () => {
      void folhaExtrasQuery.refetch();
      void repassesFranklynQuery.refetch();
    },
  });

const repassesFranklyn = (repassesFranklynQuery.data ?? []) as any[];
const totalRepasseFranklynPendente = repassesFranklyn.reduce(
  (total, item) =>
    String(item?.repasseStatus || "pendente") === "pendente"
      ? total + Number(item?.valor || 0)
      : total,
  0
);

const removeValesMutation =
  trpc.folhaExtras.removeValesFromCurrentForward.useMutation({
    onSuccess: () => {
      void folhaExtrasQuery.refetch();
      void repassesFranklynQuery.refetch();
    },
  });
  
const todosFuncionarios = useMemo(() => {
  const rows = (funcionariosQuery.data ?? []) as any[];

  return rows.map((f) => ({
    ...f,
    id: f.id,
    nome: f.nome,
    cpf: f.cpf || f.documento || "",
    pix: f.pix || f.chavePix || f.chave_pix || "",
    dataNascimento:
      f.dataNascimento || f.data_nascimento || f.nascimento || "",
    funcao: f.funcao,
    loja_id: f.loja_id ?? f.lojaId,
    dataAdmissao: f.dataAdmissao || f.data_admissao || "",
    dataDesligamento:
      f.dataDesligamento || f.data_desligamento || null,
    dataReativacao:
      f.dataReativacao || f.data_reativacao || null,
    dataExperiencia45:
      f.dataExperiencia45 || f.data_experiencia_45 || "",
    dataExperiencia90:
      f.dataExperiencia90 || f.data_experiencia_90 || "",
    status: (f.status || "ativo") as "ativo" | "inativo" | "experiencia",
    tipoMeta: (f.tipoMeta || f.tipo_meta || "") as "meta1" | "meta2" | "",
    dataDemissao: f.dataDemissao || f.data_demissao || "",
    debitoPendente: Number(f.debitoPendente || f.debito_pendente || 0),
    dataFeedbackProxima:
      f.dataFeedbackProxima || f.data_feedback_proxima || "",
    dataFeriasInicio: f.dataFeriasInicio || f.data_ferias_inicio || "",
    dataFeriasFim: f.dataFeriasFim || f.data_ferias_fim || "",
    dataFerias2Inicio: f.dataFerias2Inicio || f.data_ferias_2_inicio || "",
    dataFerias2Fim: f.dataFerias2Fim || f.data_ferias_2_fim || "",
    telefone: f.telefone || f.celular || f.whatsapp || "",
    email: f.email || "",
    rg: f.rg || "",
    pis: f.pis || f.pisPasep || f.pis_pasep || "",
    banco: f.banco || "",
    agencia: f.agencia || "",
    conta: f.conta || f.contaBancaria || f.conta_bancaria || "",
    tipoConta: f.tipoConta || f.tipo_conta || "",
    endereco: f.endereco || f.logradouro || "",
    numeroEndereco: f.numeroEndereco || f.numero_endereco || f.numero || "",
    complemento: f.complemento || "",
    bairro: f.bairro || "",
    cidade: f.cidade || "",
    estado: f.estado || f.uf || "",
    cep: f.cep || "",
  }));
}, [funcionariosQuery.data]);

const funcionarioDetalheAtual = useMemo(() => {
  if (!funcionarioDetalheId) return null;

  return (
    todosFuncionarios.find(
      (funcionario: any) => Number(funcionario.id) === Number(funcionarioDetalheId)
    ) || null
  );
}, [funcionarioDetalheId, todosFuncionarios]);

const funcionarioEdicaoCamposInvalidos = {
  nome: !funcionarioEdicaoForm.nome.trim(),
  cpf: !funcionarioEdicaoForm.cpf.trim(),
  pix: !funcionarioEdicaoForm.pix.trim(),
  dataNascimento: !funcionarioEdicaoForm.dataNascimento,
  funcao: !funcionarioEdicaoForm.funcao,
  tipoMeta:
    funcionarioEdicaoForm.funcao === "consultor_vendas" &&
    !funcionarioEdicaoForm.tipoMeta,
  dataAdmissao: !funcionarioEdicaoForm.dataAdmissao,
};

const funcionarioEdicaoValida = !Object.values(
  funcionarioEdicaoCamposInvalidos
).some(Boolean);

function abrirEdicaoFuncionarioDetalhe() {
  const funcionario = funcionarioDetalheAtual as any;
  if (!funcionario) return;

  setFuncionarioEdicaoForm({
    nome: String(funcionario.nome || ""),
    cpf: String(funcionario.cpf || ""),
    pix: String(
      funcionario.pix || funcionario.chavePix || funcionario.chave_pix || ""
    ),
    dataNascimento: formatarDataInputFuncionario(
      funcionario.dataNascimento ||
        funcionario.data_nascimento ||
        funcionario.nascimento
    ),
    funcao: String(funcionario.funcao || "mecanico") as FuncaoFuncionarioId,
    tipoMeta:
      Number(funcionario.lojaId ?? funcionario.loja_id ?? lojaId) === 5 &&
      String(funcionario.funcao || "") === "consultor_vendas"
        ? "meta2"
        : (String(
            funcionario.tipoMeta || funcionario.tipo_meta || ""
          ) as TipoMetaFuncionario),
    dataAdmissao: formatarDataInputFuncionario(
      funcionario.dataAdmissao || funcionario.data_admissao
    ),
    cargoConfianca: Boolean(
      Number(funcionario.cargoConfianca ?? funcionario.cargo_confianca ?? 0)
    ),
    isPj: Boolean(
      Number(funcionario.isPj ?? funcionario.cargo_confianca ?? 0)
    ),
    horarioEntrada1: String(
      funcionario.horarioEntrada1 || funcionario.horario_entrada_1 || ""
    ),
    duracaoAlmocoMinutos: textoDuracaoAlmoco(funcionario.duracaoAlmocoMinutos),
    horarioSaida2: String(
      funcionario.horarioSaida2 || funcionario.horario_saida_2 || ""
    ),
  });
  setTentouSalvarFuncionarioDetalhe(false);
  setEditandoFuncionarioDetalhe(true);
}

async function salvarEdicaoFuncionarioDetalhe() {
  const funcionario = funcionarioDetalheAtual as any;
  if (!funcionario) return;

  setTentouSalvarFuncionarioDetalhe(true);

  if (!funcionarioEdicaoValida) {
    const faltando: string[] = [];
    if (funcionarioEdicaoCamposInvalidos.nome) faltando.push("Nome completo");
    if (funcionarioEdicaoCamposInvalidos.cpf) faltando.push("CPF");
    if (funcionarioEdicaoCamposInvalidos.pix) faltando.push("PIX");
    if (funcionarioEdicaoCamposInvalidos.dataNascimento)
      faltando.push("Data de aniversário");
    if (funcionarioEdicaoCamposInvalidos.funcao) faltando.push("Função");
    if (funcionarioEdicaoCamposInvalidos.tipoMeta)
      faltando.push("Tipo de meta / comissão");
    if (funcionarioEdicaoCamposInvalidos.dataAdmissao)
      faltando.push("Data de admissão");

    alert(
      `Preencha todos os campos obrigatórios antes de salvar:

- ${faltando.join(
        "\n- "
      )}`
    );
    return;
  }

  const erroAlmoco = erroDuracaoAlmoco(funcionarioEdicaoForm.duracaoAlmocoMinutos);
  if (erroAlmoco) {
    alert(erroAlmoco);
    return;
  }

  try {
    await updateFuncionarioDetalheMutation.mutateAsync({
      id: Number(funcionario.id),
      lojaId: Number(funcionario.loja_id ?? funcionario.lojaId ?? lojaId),
      nome: funcionarioEdicaoForm.nome.trim(),
      cpf: funcionarioEdicaoForm.cpf.trim(),
      pix: funcionarioEdicaoForm.pix.trim(),
      dataNascimento: dataFuncionarioParaApi(
        funcionarioEdicaoForm.dataNascimento
      ),
      funcao: String(funcionario.funcao || funcionarioEdicaoForm.funcao) as FuncaoFuncionarioId,
      tipoMeta:
        String(funcionario.funcao || funcionarioEdicaoForm.funcao) === "consultor_vendas"
          ? Number(funcionario.lojaId ?? funcionario.loja_id ?? lojaId) === 5
            ? "meta2"
            : (funcionarioEdicaoForm.tipoMeta as "meta1" | "meta2")
          : null,
      dataAdmissao: dataFuncionarioParaApi(funcionarioEdicaoForm.dataAdmissao),
      cargoConfianca: funcionarioEdicaoForm.cargoConfianca,
        isPj: funcionarioEdicaoForm.isPj,
      horarioEntrada1: funcionarioEdicaoForm.horarioEntrada1 || null,
      duracaoAlmocoMinutos: minutosDuracaoAlmoco(funcionarioEdicaoForm.duracaoAlmocoMinutos),
      horarioSaida1: null,
      horarioEntrada2: null,
      horarioSaida2: funcionarioEdicaoForm.horarioSaida2 || null,
    });
  } catch (error: any) {
    console.error(error);
    alert(error?.message ?? "Erro ao atualizar funcionário");
  }
}

const funcionariosDaCidade = useMemo(() => {
  // REATIVACAO_POR_COMPETENCIA_V1
  //
  // A Folha trabalha por COMPETÊNCIA mensal.
  // Portanto admissão/desligamento/reativação precisam ser
  // analisados pelo mês/ano, e não comparando apenas com o dia 1º.
  //
  // Exemplo:
  // funcionário reativado em 20/08/2026
  // deve participar da folha 08/2026.

  const competenciaAtual =
    Number(ano) * 100 +
    Number(mes);

  function competenciaDaData(
    value: any
  ): number | null {
    if (!value) return null;

    const data =
      value instanceof Date
        ? value
        : new Date(value);

    if (
      Number.isNaN(
        data.getTime()
      )
    ) {
      return null;
    }

    return (
      data.getUTCFullYear() *
        100 +
      (data.getUTCMonth() + 1)
    );
  }

  return todosFuncionarios.filter(
    (f: any) => {
      if (
        Number(
          f.loja_id ??
            f.lojaId
        ) !== Number(lojaId)
      ) {
        return false;
      }

      const competenciaDesligamento =
        competenciaDaData(
          f.dataDesligamento
        );

      const competenciaReativacao =
        competenciaDaData(
          f.dataReativacao
        );

      // FUNCIONÁRIO ATIVO
      if (f.status === "ativo") {
        // Nunca foi desligado.
        if (
          competenciaDesligamento ===
          null
        ) {
          return true;
        }

        // Foi desligado e depois reativado.
        //
        // Aparece:
        // - até o mês do desligamento;
        // - a partir do próprio mês da reativação.
        //
        // Não aparece somente no intervalo em que
        // realmente esteve desligado.
        if (
          competenciaReativacao !==
          null
        ) {
          return (
            competenciaAtual <=
              competenciaDesligamento ||
            competenciaAtual >=
              competenciaReativacao
          );
        }

        // Mantém compatibilidade para cadastros antigos
        // que estejam ATIVOS mas sem data de reativação.
        return true;
      }

      // FUNCIONÁRIO INATIVO
      if (f.status === "inativo") {
        if (
          competenciaDesligamento ===
          null
        ) {
          return false;
        }

        if (
          competenciaReativacao !==
          null
        ) {
          return (
            competenciaAtual <=
              competenciaDesligamento ||
            competenciaAtual >=
              competenciaReativacao
          );
        }

        // O mês do desligamento ainda pertence à folha,
        // pois pode existir valor a receber naquele mês.
        return (
          competenciaAtual <=
          competenciaDesligamento
        );
      }

      return true;
    }
  );
}, [lojaId, todosFuncionarios, ano, mes]);

function updateFolhas(next: FolhaMensal[]) {
  setFolhas(next);
}

function getFuncionarioById(funcionarioId: number) {
  return todosFuncionarios.find((f) => f.id === funcionarioId) || null;
}

useEffect(() => {
  const rows = (folhaBaseQuery.data ?? []) as any[];

  const agrupado = new Map<string, FolhaMensal>();

  for (const row of rows) {
    const key = `${row.funcionarioId}-${row.lojaId}-${row.ano}-${row.mes}`;

    if (!agrupado.has(key)) {
      agrupado.set(key, {
        id: key,
        ano: row.ano,
        mes: row.mes,
        loja_id: row.lojaId,
        funcionarioId: row.funcionarioId,
        nome: todosFuncionarios.find((f) => Number(f.id) === Number(row.funcionarioId))?.nome || "",
        funcao: todosFuncionarios.find((f) => Number(f.id) === Number(row.funcionarioId))?.funcao || "",
        tipoMeta: (todosFuncionarios.find((f) => Number(f.id) === Number(row.funcionarioId))?.tipoMeta || "") as any,
regraMeta: "",

        sem1: 0,
        perc1: 0,
        com1: 0,

        sem2: 0,
        perc2: 0,
        com2: 0,

        sem3: 0,
        perc3: 0,
        com3: 0,

        sem4: 0,
        perc4: 0,
        com4: 0,

        sem5Extra: 0,
        perc5Extra: 0,
        com5Extra: 0,
        percManual5Extra: null,

        totalLiquidez: 0,
        totalComissao: 0,

        premiacoesManuais: [],
        premiacao: 0,

        vales: [],
        vale: 0,

        aluguel: 0,
        inss: 0,
        adiant: 0,
        holerite: 0,

        observacoes: [],
        boleto: 0,

        ultimaAlteracaoPor: (row as any).ultimaAlteracaoPor || null,
        ultimaAlteracaoEm: (row as any).ultimaAlteracaoEm || null,
        } as any);
    }

    const item = agrupado.get(key)!;

    if (row.semana === 1) {
       item.sem1 = Number(row.liquidez || 0);
       item.percManual1 =
       row.percentualManual !== null && row.percentualManual !== undefined
       ? Number(row.percentualManual)
       : null;
       item.perc1 = Number(row.percentualComissao || 0);
       item.com1 = Number(row.valorComissao || 0);
       (item as any).funcaoSemana1 =
         row.funcaoSemana === "vendedor" || row.funcaoSemana === "mecanico"
           ? row.funcaoSemana
           : null;
       try {
         const rawComposicao = (row as any).composicaoSemana;
         const composicao = Array.isArray(rawComposicao)
           ? rawComposicao
           : typeof rawComposicao === "string" && rawComposicao.trim()
           ? JSON.parse(rawComposicao)
           : null;
         (item as any).composicaoSemana1 = Array.isArray(composicao) ? composicao : null;
       } catch {
         (item as any).composicaoSemana1 = null;
       }

       (item as any).ultimaAlteracaoPor1 = (row as any).ultimaAlteracaoPor || null;
       (item as any).ultimaAlteracaoEm1 = (row as any).ultimaAlteracaoEm || null;
    }

    if (row.semana === 2) {
  item.sem2 = Number(row.liquidez || 0);
  item.percManual2 =
    row.percentualManual !== null && row.percentualManual !== undefined
      ? Number(row.percentualManual)
      : null;
  item.perc2 = Number(row.percentualComissao || 0);
  item.com2 = Number(row.valorComissao || 0);
  (item as any).funcaoSemana2 =
    row.funcaoSemana === "vendedor" || row.funcaoSemana === "mecanico"
      ? row.funcaoSemana
      : null;
  try {
    const rawComposicao = (row as any).composicaoSemana;
    const composicao = Array.isArray(rawComposicao)
      ? rawComposicao
      : typeof rawComposicao === "string" && rawComposicao.trim()
      ? JSON.parse(rawComposicao)
      : null;
    (item as any).composicaoSemana2 = Array.isArray(composicao) ? composicao : null;
  } catch {
    (item as any).composicaoSemana2 = null;
  }

  (item as any).ultimaAlteracaoPor2 = (row as any).ultimaAlteracaoPor || null;
  (item as any).ultimaAlteracaoEm2 = (row as any).ultimaAlteracaoEm || null;
}

if (row.semana === 3) {
  item.sem3 = Number(row.liquidez || 0);
  item.percManual3 =
    row.percentualManual !== null && row.percentualManual !== undefined
      ? Number(row.percentualManual)
      : null;
  item.perc3 = Number(row.percentualComissao || 0);
  item.com3 = Number(row.valorComissao || 0);
  (item as any).funcaoSemana3 =
    row.funcaoSemana === "vendedor" || row.funcaoSemana === "mecanico"
      ? row.funcaoSemana
      : null;
  try {
    const rawComposicao = (row as any).composicaoSemana;
    const composicao = Array.isArray(rawComposicao)
      ? rawComposicao
      : typeof rawComposicao === "string" && rawComposicao.trim()
      ? JSON.parse(rawComposicao)
      : null;
    (item as any).composicaoSemana3 = Array.isArray(composicao) ? composicao : null;
  } catch {
    (item as any).composicaoSemana3 = null;
  }

  (item as any).ultimaAlteracaoPor3 = (row as any).ultimaAlteracaoPor || null;
  (item as any).ultimaAlteracaoEm3 = (row as any).ultimaAlteracaoEm || null;
}

if (row.semana === 4) {
  item.sem4 = Number(row.liquidez || 0);
  item.percManual4 =
    row.percentualManual !== null && row.percentualManual !== undefined
      ? Number(row.percentualManual)
      : null;
  item.perc4 = Number(row.percentualComissao || 0);
  item.com4 = Number(row.valorComissao || 0);
  (item as any).funcaoSemana4 =
    row.funcaoSemana === "vendedor" || row.funcaoSemana === "mecanico"
      ? row.funcaoSemana
      : null;
  try {
    const rawComposicao = (row as any).composicaoSemana;
    const composicao = Array.isArray(rawComposicao)
      ? rawComposicao
      : typeof rawComposicao === "string" && rawComposicao.trim()
      ? JSON.parse(rawComposicao)
      : null;
    (item as any).composicaoSemana4 = Array.isArray(composicao) ? composicao : null;
  } catch {
    (item as any).composicaoSemana4 = null;
  }

  (item as any).ultimaAlteracaoPor4 = (row as any).ultimaAlteracaoPor || null;
  (item as any).ultimaAlteracaoEm4 = (row as any).ultimaAlteracaoEm || null;
}

if (row.semana === 7) {
  (item as any).sem5Extra = Number(row.liquidez || 0);
  (item as any).percManual5Extra =
    row.percentualManual !== null && row.percentualManual !== undefined
      ? Number(row.percentualManual)
      : null;
  (item as any).perc5Extra = Number(row.percentualComissao || 0);
  (item as any).com5Extra = Number(row.valorComissao || 0);
  (item as any).funcaoSemana5 =
    row.funcaoSemana === "vendedor" || row.funcaoSemana === "mecanico"
      ? row.funcaoSemana
      : null;
  try {
    const rawComposicao = (row as any).composicaoSemana;
    const composicao = Array.isArray(rawComposicao)
      ? rawComposicao
      : typeof rawComposicao === "string" && rawComposicao.trim()
      ? JSON.parse(rawComposicao)
      : null;
    (item as any).composicaoSemana5 = Array.isArray(composicao) ? composicao : null;
  } catch {
    (item as any).composicaoSemana5 = null;
  }
  (item as any).ultimaAlteracaoPor5 = (row as any).ultimaAlteracaoPor || null;
  (item as any).ultimaAlteracaoEm5 = (row as any).ultimaAlteracaoEm || null;
}

if (row.semana === 5) {
  const funcionarioLinha = todosFuncionarios.find(
    (f) => Number(f.id) === Number(row.funcionarioId)
  );
  const ehSupervisoraAci =
    Number(row.lojaId) === 5 && funcionarioLinha?.funcao === "supervisor";

  if (ehSupervisoraAci) {
    (item as any).sem5 = Number(row.liquidez || 0);
  } else {
    (item as any).liquidezLojaGerente = Number(row.liquidez || 0);
    (item as any).percLojaGerente = Number(row.percentualComissao || 0);
    (item as any).comLojaGerente = Number(row.valorComissao || 0);
  }
}

if (row.semana === 6) {
  (item as any).sem6 = Number(row.liquidez || 0);
}
}
setFolhas(Array.from(agrupado.values()));
}, [folhaBaseQuery.data, todosFuncionarios]);
  const trocasFuncaoCompetencia = useMemo(() => {
    return ((trocasFuncaoQuery.data ?? []) as any[]).map((item) => ({
      ...item,
      id: Number(item.id),
      funcionarioId: Number(item.funcionarioId),
      lojaId: Number(item.lojaId),
      quantidadeAnterior1: Number(item.quantidadeAnterior1 || 0),
      quantidadeAnterior2: Number(item.quantidadeAnterior2 || 0),
      valorFixoAnterior: Number(item.valorFixoAnterior || 0),
    })) as TrocaFuncaoMes[];
  }, [trocasFuncaoQuery.data]);

  const trocaFuncaoPorFuncionario = useMemo(() => {
    const map = new Map<number, TrocaFuncaoMes>();
    for (const troca of trocasFuncaoCompetencia) {
      if (!map.has(Number(troca.funcionarioId))) {
        map.set(Number(troca.funcionarioId), troca);
      }
    }
    return map;
  }, [trocasFuncaoCompetencia]);

  const linhas = useMemo<LinhaComQuadrante[]>(() => {
    const resumoFuncionariosLoja = funcionariosDaCidade.map((funcionario) => {
  const folhaFuncionario = folhas.find(
    (f) =>
      f.loja_id === lojaId &&
      f.ano === ano &&
      f.mes === mes &&
      f.funcionarioId === funcionario.id
  );

  const totalLiquidez =
    Number(folhaFuncionario?.sem1 || 0) +
    Number(folhaFuncionario?.sem2 || 0) +
    Number(folhaFuncionario?.sem3 || 0) +
    Number(folhaFuncionario?.sem4 || 0) +
    Number((folhaFuncionario as any)?.sem5Extra || 0);

  return {
    nome: funcionario.nome,
    funcao: funcionario.funcao,
    totalLiquidez,
  };
});
    return [...funcionariosDaCidade]
  .sort((a, b) => {
    const ordemFuncao: Record<string, number> = {
      vendedor: 1,
      mecanico: 2,
      auxiliar_mecanico: 3,
    };

    const ordemA = ordemFuncao[a.funcao] ?? 99;
    const ordemB = ordemFuncao[b.funcao] ?? 99;

    if (ordemA !== ordemB) return ordemA - ordemB;

    return String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR");
  })
  .map((func) => {
      const existente = folhas.find(
        (f) =>
          f.loja_id === lojaId &&
          f.ano === ano &&
          f.mes === mes &&
          f.funcionarioId === func.id
      );

      const trocaFuncaoMes =
        trocaFuncaoPorFuncionario.get(Number(func.id)) || null;

      const funcaoMetaCalculo =
  func.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7)
    ? "vendedor"
    : func.funcao;

      const isGerenteSaoJose =
  func.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7);

const tipoMetaEfetivo =
  func.funcao === "consultor_vendas" && (lojaId === 5 || ehConsultorSulMensal(lojaId))
    ? "meta2"
    : func.tipoMeta;

const meta = findMetaForFuncionario({
  funcionarioNome: func.nome,
  funcao: isGerenteSaoJose ? "vendedor" : func.funcao,
  cidade: selectedLoja,
  tipoMeta: tipoMetaEfetivo,
});

      const baseLocal =
        existente ||
        buildEmptyLine({
          ano,
          mes,
          loja_id: lojaId,
          funcionarioId: func.id,
          nome: func.nome,
          funcao: func.funcao,
          tipoMeta: tipoMetaEfetivo,
          regraMeta: meta?.regra || "Sem meta cadastrada",
        });

      const extras = folhaExtrasQuery.data;

      const descontosFuncionario =
        extras?.descontosByFuncionario?.[func.id] || {
          aluguel: 0,
          inss: 0,
          adiant: 0,
          holerite: 0,
        };

      const base = {
        ...baseLocal,
        premiacoesManuais: extras?.premiacoesByFuncionario?.[func.id] || [],
        vales: extras?.valesByFuncionario?.[func.id] || [],
        observacoes: extras?.observacoesByFuncionario?.[func.id] || [],
        aluguel: descontosFuncionario.aluguel,
        inss: descontosFuncionario.inss,
        adiant: descontosFuncionario.adiant,
        holerite: descontosFuncionario.holerite,
      };

     const calculado = computeFolhaLinha({
  meta,
  funcao: funcaoMetaCalculo,
  cidade: selectedLoja,
  funcionarioNome: func.nome,
  tipoMeta: tipoMetaEfetivo,
  sem1: base.sem1,
  sem2: base.sem2,
  sem3: base.sem3,
  sem4: base.sem4,
  percManual1:
  func.funcao === "vendedor" || func.funcao === "mecanico"
    ? null
    : base.percManual1,

percManual2:
  func.funcao === "vendedor" || func.funcao === "mecanico"
    ? null
    : base.percManual2,

percManual3:
  func.funcao === "vendedor" || func.funcao === "mecanico"
    ? null
    : base.percManual3,

percManual4:
  func.funcao === "vendedor" || func.funcao === "mecanico"
    ? null
    : base.percManual4,
  premiacoesManuais: base.premiacoesManuais || [],
  vales: base.vales || [],
  aluguel: base.aluguel,
  inss: base.inss,
  adiant: base.adiant,
  holerite: base.holerite,
});

const calculadoAjustado = { ...calculado };

// Quando a função exercida foi registrada por semana, o percentual e a comissão
// daquela semana são históricos e prevalecem sobre a função atual do cadastro.
// Assim uma mudança Mecânico -> Vendedor no meio do mês não reescreve o passado.
([1, 2, 3, 4] as const).forEach((semana) => {
  const funcaoSemana = (base as any)[`funcaoSemana${semana}`];
  const composicaoSemana = getComposicaoSemana(base as any, semana);
  const possuiHistorico =
    funcaoSemana === "vendedor" ||
    funcaoSemana === "mecanico" ||
    composicaoSemana.length > 0;

  if (!possuiHistorico) return;

  (calculadoAjustado as any)[`perc${semana}`] = Number(
    (base as any)[`perc${semana}`] || 0
  );
  (calculadoAjustado as any)[`com${semana}`] = Number(
    (base as any)[`com${semana}`] || 0
  );
});

// A quinta semana real usa semana=7 no banco para não conflitar com os
// registros internos 5/6 já usados por gerente e ACI.
const sem5Extra = Number((base as any).sem5Extra || 0);
let perc5Extra = Number((base as any).perc5Extra || 0);
let com5Extra = Number((base as any).com5Extra || 0);
const composicaoSem5 = getComposicaoSemana(base as any, 5);
const possuiHistoricoSem5 =
  (base as any).funcaoSemana5 === "vendedor" ||
  (base as any).funcaoSemana5 === "mecanico" ||
  composicaoSem5.length > 0;

if (sem5Extra > 0 && !possuiHistoricoSem5) {
  const funcaoSem5Calculo =
    func.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7)
      ? "vendedor"
      : func.funcao;
  const metaSem5 = findMetaForFuncionario({
    funcionarioNome: func.nome,
    funcao: funcaoSem5Calculo,
    cidade: selectedLoja,
    tipoMeta: tipoMetaEfetivo,
  });
  const calculoSem5 = computeFolhaLinha({
    meta: metaSem5,
    funcao: funcaoSem5Calculo,
    cidade: selectedLoja,
    funcionarioNome: func.nome,
    tipoMeta: tipoMetaEfetivo,
    sem1: sem5Extra,
    sem2: 0,
    sem3: 0,
    sem4: 0,
    percManual1: Number((base as any).percManual5Extra || 0) > 0
      ? Number((base as any).percManual5Extra)
      : null,
    percManual2: null,
    percManual3: null,
    percManual4: null,
    premiacoesManuais: [],
    vales: [],
    aluguel: 0,
    inss: 0,
    adiant: 0,
    holerite: 0,
  });
  perc5Extra = Number(calculoSem5.perc1 || 0);
  com5Extra = Number(calculoSem5.com1 || 0);
}

(calculadoAjustado as any).sem5Extra = sem5Extra;
(calculadoAjustado as any).perc5Extra = perc5Extra;
(calculadoAjustado as any).com5Extra = com5Extra;

if (
  Number(base.percManual1 || 0) > 0 &&
  base.funcao !== "vendedor" &&
  base.funcao !== "mecanico" &&
  !(base.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7))
) {
  calculadoAjustado.perc1 = Number(base.percManual1);

  calculadoAjustado.com1 = Number(
    (
      base.funcao === "consultor_vendas"
        ? Number(base.sem1 || 0) * Number(base.percManual1)
        : Number(base.sem1 || 0) * (Number(base.percManual1) / 100)
    ).toFixed(2)
  );
}

if (
  Number(base.percManual2 || 0) > 0 &&
  base.funcao !== "vendedor" &&
  base.funcao !== "mecanico" &&
  !(base.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7))
) {
  calculadoAjustado.perc2 = Number(base.percManual2);

  calculadoAjustado.com2 = Number(
    (
      base.funcao === "consultor_vendas"
        ? Number(base.sem2 || 0) * Number(base.percManual2)
        : Number(base.sem2 || 0) * (Number(base.percManual2) / 100)
    ).toFixed(2)
  );
}

if (
  Number(base.percManual3 || 0) > 0 &&
  base.funcao !== "vendedor" &&
  base.funcao !== "mecanico" &&
  !(base.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7))
) {
  calculadoAjustado.perc3 = Number(base.percManual3);

  calculadoAjustado.com3 = Number(
    (
      base.funcao === "consultor_vendas"
        ? Number(base.sem3 || 0) * Number(base.percManual3)
        : Number(base.sem3 || 0) * (Number(base.percManual3) / 100)
    ).toFixed(2)
  );
}

if (
  Number(base.percManual4 || 0) > 0 &&
  base.funcao !== "vendedor" &&
  base.funcao !== "mecanico" &&
  !(base.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7))
) {
  calculadoAjustado.perc4 = Number(base.percManual4);

  calculadoAjustado.com4 = Number(
    (
      base.funcao === "consultor_vendas"
        ? Number(base.sem4 || 0) * Number(base.percManual4)
        : Number(base.sem4 || 0) * (Number(base.percManual4) / 100)
    ).toFixed(2)
  );
}

if (func.funcao !== "supervisor") {
  calculadoAjustado.totalComissao =
    Number(calculadoAjustado.com1 || 0) +
    Number(calculadoAjustado.com2 || 0) +
    Number(calculadoAjustado.com3 || 0) +
    Number(calculadoAjustado.com4 || 0) +
    Number((calculadoAjustado as any).com5Extra || 0);

  calculadoAjustado.totalLiquidez =
    Number(calculadoAjustado.totalLiquidez || 0) + sem5Extra;
}

// MECANICO_GRAVATAI_SETEMBRO_CALCULO_V2
// Regra TEMPORÁRIA somente para MECÂNICO de Gravataí em 09/2026.
//
// Setembro/2026:
// até 7.999,99       = 10%
// 8.000 a 9.999,99  = 12%
// 10.000 a 14.999,99 = 15%
// 15.000 ou mais     = 17%
//
// Outubro e demais competências continuam com a regra tradicional.
if (
  Number(lojaId) === 7 &&
  Number(ano) === 2026 &&
  Number(mes) === 9 &&
  String(func.funcao || "")
    .trim()
    .toLowerCase() === "mecanico"
) {
  const percentualMecanicoGravataiSetembro = (
    valorBruto: number
  ) => {
    const valor =
      Number(valorBruto || 0);

    if (valor <= 0) return 0;
    if (valor < 8000) return 10;
    if (valor < 10000) return 12;
    if (valor < 15000) return 15;

    return 17;
  };

  const liquidez1 =
    Number(base.sem1 || 0);

  const liquidez2 =
    Number(base.sem2 || 0);

  const liquidez3 =
    Number(base.sem3 || 0);

  const liquidez4 =
    Number(base.sem4 || 0);

  const liquidez5 =
    Number(sem5Extra || 0);

  const perc1 =
    percentualMecanicoGravataiSetembro(
      liquidez1
    );

  const perc2 =
    percentualMecanicoGravataiSetembro(
      liquidez2
    );

  const perc3 =
    percentualMecanicoGravataiSetembro(
      liquidez3
    );

  const perc4 =
    percentualMecanicoGravataiSetembro(
      liquidez4
    );

  const perc5 =
    percentualMecanicoGravataiSetembro(
      liquidez5
    );

  calculadoAjustado.perc1 =
    perc1;

  calculadoAjustado.perc2 =
    perc2;

  calculadoAjustado.perc3 =
    perc3;

  calculadoAjustado.perc4 =
    perc4;

  (calculadoAjustado as any).perc5Extra =
    perc5;

  calculadoAjustado.com1 =
    Number(
      (
        liquidez1 *
        (perc1 / 100)
      ).toFixed(2)
    );

  calculadoAjustado.com2 =
    Number(
      (
        liquidez2 *
        (perc2 / 100)
      ).toFixed(2)
    );

  calculadoAjustado.com3 =
    Number(
      (
        liquidez3 *
        (perc3 / 100)
      ).toFixed(2)
    );

  calculadoAjustado.com4 =
    Number(
      (
        liquidez4 *
        (perc4 / 100)
      ).toFixed(2)
    );

  (calculadoAjustado as any).com5Extra =
    Number(
      (
        liquidez5 *
        (perc5 / 100)
      ).toFixed(2)
    );

  calculadoAjustado.totalComissao =
    Number(
      (
        Number(
          calculadoAjustado.com1 || 0
        ) +
        Number(
          calculadoAjustado.com2 || 0
        ) +
        Number(
          calculadoAjustado.com3 || 0
        ) +
        Number(
          calculadoAjustado.com4 || 0
        ) +
        Number(
          (calculadoAjustado as any)
            .com5Extra || 0
        )
      ).toFixed(2)
    );
}

// Regra exclusiva mensal dos Consultores de São Leopoldo (6) e Gravataí (7).
// SEM1 representa o Total de Carros do mês.
if (func.funcao === "consultor_vendas" && ehConsultorSulMensal(lojaId)) {
  const calculoConsultorSul = calcularConsultorSulMensal(Number(base.sem1 || 0), {
    naoAcumulativa: consultorSulPremiacaoNaoAcumulativa(lojaId, ano, mes),
  });
  const premiacaoManualConsultorSul = (base.premiacoesManuais || []).reduce(
    (total: number, item: any) => total + Number(item?.valor || 0),
    0
  );

  calculadoAjustado.perc1 = calculoConsultorSul.valorPorCarro;
  calculadoAjustado.perc2 = 0;
  calculadoAjustado.perc3 = 0;
  calculadoAjustado.perc4 = 0;
  calculadoAjustado.com1 = calculoConsultorSul.comissao;
  calculadoAjustado.com2 = 0;
  calculadoAjustado.com3 = 0;
  calculadoAjustado.com4 = 0;
  (calculadoAjustado as any).com5Extra = 0;
  (calculadoAjustado as any).perc5Extra = 0;
  calculadoAjustado.totalLiquidez = calculoConsultorSul.totalCarros;
  calculadoAjustado.totalComissao = calculoConsultorSul.comissao;
  calculadoAjustado.premiacao = calculoConsultorSul.premiacao + premiacaoManualConsultorSul;
  (calculadoAjustado as any).detalhesPremiacaoConsultorSul = calculoConsultorSul.detalhesPremiacao;
}
const quadrante = getQuadrante(
  lojaId,
  func.funcao,
  ano,
  mes,
  tipoMetaEfetivo
);

if (func.funcao === "supervisor" && lojaId !== 5) {
  const resumo = resumoSupervisorQuery.data as any;

  const totalGrupo =
    Number(resumo?.joinville || 0) +
    Number(resumo?.blumenau || 0) +
    Number(resumo?.saoJose || 0) +
    Number(resumo?.florianopolis || 0);

  const calculoGrupoSupervisor =
  calcularPremiacaoSupervisorGrupo({
    liquidezTotalGrupo: totalGrupo,
  });

calculadoAjustado.premiacao =
  Number(calculadoAjustado.premiacao || 0) +
  Number(calculoGrupoSupervisor.totalPorLoja || 0);
}

if (func.funcao === "supervisor" && lojaId === 5) {
  const calculoAci = calcularSupervisoraAci({
    joinville: Number(base.sem1 || 0),
    blumenau: Number(base.sem2 || 0),
    saoJose: Number(base.sem3 || 0),
    florianopolis: Number(base.sem4 || 0),
    gravatai: Number((base as any).sem5 || 0),
    saoLeopoldo: Number((base as any).sem6 || 0),
  });

  calculadoAjustado.com1 = 0;
  calculadoAjustado.com2 = 0;
  calculadoAjustado.com3 = 0;
  calculadoAjustado.com4 = 0;
  calculadoAjustado.totalLiquidez = calculoAci.totalCarros;
  calculadoAjustado.totalComissao = calculoAci.comissao;

  (calculadoAjustado as any).aciTotalCarros = calculoAci.totalCarros;
  (calculadoAjustado as any).aciValorPorCarro = calculoAci.valorPorCarro;
  (calculadoAjustado as any).aciTotalComFixo = calculoAci.totalComFixo;
}

if (
  func.funcao === "gerente" &&
  (lojaId === 3 || lojaId === 6 || lojaId === 7)
) {
  const liquidezLoja = Number((base as any).liquidezLojaGerente || 0);

  const metaGerente = findMetaForFuncionario({
    funcionarioNome: func.nome,
    funcao: "gerente",
    cidade: selectedLoja,
    tipoMeta: func.tipoMeta,
  });

  const calculoLoja = computeFolhaLinha({
    meta: metaGerente,
    funcao: "gerente",
    cidade: selectedLoja,
    funcionarioNome: func.nome,
    tipoMeta: func.tipoMeta,
    sem1: liquidezLoja,
    sem2: 0,
    sem3: 0,
    sem4: 0,
    premiacoesManuais: [],
    vales: [],
    aluguel: 0,
    inss: 0,
    adiant: 0,
    holerite: 0,
  });

  // META_LOJA_GERENTE_GRAVATAI_V1
  // Gravataí possui uma tabela própria para a LIQUIDEZ DA LOJA.
  //
  // Até 359.999,99       = 0,50%
  // 360.000 a 439.999,99 = 1,00%
  // 440.000 a 479.999,99 = 1,50%
  // 480.000 ou mais      = 2,00%
  //
  // As vendas pessoais do gerente continuam usando
  // normalmente as regras semanais SEM1...SEM5.

  // META_GERENTE_SAO_JOSE_RENAN_V1
  const percentualLojaGerente =
    Number(lojaId) === 3
      ? liquidezLoja <= 0
        ? 0
        : liquidezLoja < 360000
        ? 0.5
        : liquidezLoja < 400000
        ? 1
        : liquidezLoja < 440000
        ? 1.5
        : liquidezLoja < 480000
        ? 2
        : liquidezLoja < 520000
        ? 2.5
        : 3
      : Number(lojaId) === 7
      ? liquidezLoja <= 0
        ? 0
        : liquidezLoja < 360000
        ? 0.5
        : liquidezLoja < 440000
        ? 1
        : liquidezLoja < 480000
        ? 1.5
        : 2
      : Number(calculoLoja.perc1 || 0);

  const comissaoLojaGerente =
    Number(
      (
        liquidezLoja *
        (percentualLojaGerente / 100)
      ).toFixed(2)
    );

  (calculadoAjustado as any).percLojaGerente =
    percentualLojaGerente;

  (calculadoAjustado as any).comLojaGerente =
    comissaoLojaGerente;

  calculadoAjustado.totalComissao =
    Number(calculadoAjustado.com1 || 0) +
    Number(calculadoAjustado.com2 || 0) +
    Number(calculadoAjustado.com3 || 0) +
    Number(calculadoAjustado.com4 || 0) +
    Number((calculadoAjustado as any).com5Extra || 0) +
    Number(comissaoLojaGerente || 0);
}

const premiacaoEspecial =
  calcularPremiacaoEspecialFuncionario({
    lojaId,
    funcionarioNome: func.nome,
    funcionariosDaLoja: resumoFuncionariosLoja,
    ano,
    mes,
  });

if (premiacaoEspecial.total > 0) {
  calculadoAjustado.premiacao =
    Number(calculadoAjustado.premiacao || 0) +
    Number(premiacaoEspecial.total || 0);

  (calculadoAjustado as any).detalhesPremiacaoEspecial =
    premiacaoEspecial.detalhes;
}

let comissaoFuncaoAnterior = 0;
let descontoFolhaProporcional: number | null = null;
let proporcaoNovaFuncao: number | null = null;
let diasFuncaoAnterior: number | null = null;
let diasFuncaoNova: number | null = null;

if (trocaFuncaoMes) {
  if (trocaFuncaoMes.funcaoAnterior === "recepcionista") {
    const configRecepcaoAnterior = getRecepcaoConfig(func.nome, selectedLoja);
    const quantidadeVendas = Number(trocaFuncaoMes.quantidadeAnterior1 || 0);
    const quantidadeEntradas = Number(trocaFuncaoMes.quantidadeAnterior2 || 0);
    const usaEntradas = lojaId === 3 || lojaId === 4;

    comissaoFuncaoAnterior = Number(
      (
        quantidadeVendas * Number(configRecepcaoAnterior.valorVenda || 0) +
        (usaEntradas
          ? quantidadeEntradas * Number(configRecepcaoAnterior.valorEntrada || 0)
          : 0)
      ).toFixed(2)
    );

    calculadoAjustado.totalComissao = Number(
      (Number(calculadoAjustado.totalComissao || 0) + comissaoFuncaoAnterior).toFixed(2)
    );
  }

  const proporcao = calcularProporcaoTrocaFuncao(
    trocaFuncaoMes.dataMudanca,
    ano,
    mes
  );

  if (proporcao) {
    proporcaoNovaFuncao = proporcao.proporcaoNovaFuncao;
    diasFuncaoAnterior = proporcao.diasFuncaoAnterior;
    diasFuncaoNova = proporcao.diasFuncaoNova;

    if (
      funcaoAnteriorUsaFolhaFixa(
        trocaFuncaoMes.funcaoAnterior,
        lojaId,
        ano,
        mes
      ) &&
      quadranteDescontaFolhaCompleta(quadrante)
    ) {
      // Quando a função anterior era Recepção, a comissão produzida antes da
      // troca não faz parte da folha fixa. Portanto, ela deve ser retirada da
      // base usada para calcular a parcela proporcional que será descontada
      // da comissão da nova função.
      const totalFolhaTransicao = Math.max(
        0,
        Number(base.inss || 0) +
          Number(base.adiant || 0) +
          Number(base.holerite || 0) -
          Number(comissaoFuncaoAnterior || 0)
      );

      descontoFolhaProporcional = Number(
        (totalFolhaTransicao * proporcao.proporcaoNovaFuncao).toFixed(2)
      );
    }
  }
}

const boletoAjustado = calcularBoletoAjustado({
  quadrante,
  funcao: func.funcao,
  lojaId,
  funcionarioNome: func.nome,
  salario: Number(base.sem1 || 0),
  totalComissao: calculadoAjustado.totalComissao,
  premiacao: calculadoAjustado.premiacao,
  vale: calculadoAjustado.vale,
  aluguel: base.aluguel,
  inss: base.inss,
  adiant: base.adiant,
  holerite: base.holerite,
  descontoFolhaProporcional,
  boletoOriginal: calculadoAjustado.boleto,
});

return {
  ...base,
  tipoMeta: tipoMetaEfetivo,
  regraMeta: meta?.regra || "Sem meta cadastrada",
  quadrante,
  ...calculadoAjustado,
  trocaFuncaoMes,
  comissaoFuncaoAnterior,
  descontoFolhaProporcional,
  proporcaoNovaFuncao,
  diasFuncaoAnterior,
  diasFuncaoNova,
  // FOLHA_ALINHADOR_DESCONTA_1PCT_BOLETO_V1
  boleto:
    quadrante === "alinhador" &&
    String(
      func.funcao || ""
    )
      .trim()
      .toLowerCase() === "alinhador"
      ? Number(
          (
            Number(
              boletoAjustado || 0
            ) -
            Number(
              umPorcentoByFuncionario[
                Number(
                  base.funcionarioId
                )
              ] || 0
            ) *
              0.01
          ).toFixed(2)
        )
      : boletoAjustado,
};

}).filter(Boolean) as LinhaComQuadrante[];
   }, [
  funcionariosDaCidade,
  folhas,
  lojaId,
  ano,
  mes,
  selectedLoja,
  folhaExtrasQuery.data,
  resumoSupervisorQuery.data,
  trocaFuncaoPorFuncionario,
  umPorcentoByFuncionario,
]);

  const funcionariosImportaveis = useMemo(() => {
    return funcionariosDaCidade.filter((funcionario: any) => {
      if (funcionario.funcao === "vendedor" || funcionario.funcao === "mecanico") {
        return true;
      }

      // O gerente de São José, Florianópolis e São Leopoldo também participa do bloco VENDA
      // para preencher a liquidez de venda.
      if (
        funcionario.funcao === "gerente" &&
        (Number(lojaId) === 3 || Number(lojaId) === 4 || Number(lojaId) === 6)
      ) {
        return true;
      }

      return false;
    });
  }, [funcionariosDaCidade, lojaId]);

  // Ao voltar do cadastro de funcionários durante uma importação, a lista da loja
  // é carregada novamente. Se o funcionário acabou de ser cadastrado com o mesmo
  // nome e função do relatório, promovemos automaticamente a divergência para OK.
  // Assim ele deixa de aparecer como “Cadastrar funcionário” sem precisar reabrir
  // ou reenviar o arquivo.
  useEffect(() => {
    if (importacaoSemana.etapa !== "conferencia") return;
    if (funcionariosDaCidade.length === 0) return;

    setImportacaoSemana((prev) => {
      if (prev.etapa !== "conferencia") return prev;

      let mudou = false;
      const itens = prev.itens.map((item) => {
        if (item.status === "ok" || item.status === "ignorado") return item;

        const candidatoPersistido = item.candidatoId
          ? funcionariosDaCidade.find(
              (funcionario: any) =>
                Number(funcionario.id) === Number(item.candidatoId)
            )
          : null;

        // Ao voltar da tela de cadastro/troca de função, preservamos o candidato
        // que já havia sido identificado antes de navegar. Se a troca foi confirmada
        // e a função agora é compatível com o bloco do relatório, promovemos para OK
        // mesmo que o nome no relatório tenha uma pequena diferença de sobrenome.
        if (candidatoPersistido) {
          const funcaoCompativelCandidato =
            item.funcaoRelatorio === "mecanico"
              ? candidatoPersistido.funcao === "mecanico"
              : candidatoPersistido.funcao === "vendedor" ||
                (candidatoPersistido.funcao === "gerente" &&
                  (Number(lojaId) === 3 ||
                    Number(lojaId) === 4 ||
                    Number(lojaId) === 6));

          if (funcaoCompativelCandidato) {
            mudou = true;
            return {
              ...item,
              funcionarioId: Number(candidatoPersistido.id),
              funcionarioNome: candidatoPersistido.nome,
              status: "ok" as const,
              candidatoId: null,
              candidatoNome: null,
              scoreCandidato: 1,
            };
          }
        }

        const nomeCanonico = normalizarNomeImportacao(item.nomeRelatorio);
        const correspondenciasMesmoNome = funcionariosDaCidade.filter(
          (funcionario: any) =>
            normalizarNomeImportacao(funcionario.nome) === nomeCanonico
        );

        // Nome exato e único na loja: nunca tratamos como novo funcionário.
        // Se a função/bloco também bater, vinculamos automaticamente. Se o bloco
        // do relatório divergir, deixamos uma confirmação manual para não alterar
        // regra financeira silenciosamente.
        if (correspondenciasMesmoNome.length !== 1) return item;

        const funcionario = correspondenciasMesmoNome[0];
        const funcaoCompativel =
          item.funcaoRelatorio === "mecanico"
            ? funcionario.funcao === "mecanico"
            : funcionario.funcao === "vendedor" ||
              (funcionario.funcao === "gerente" &&
                (Number(lojaId) === 3 ||
                  Number(lojaId) === 4 ||
                  Number(lojaId) === 6));

        mudou = true;

        if (!funcaoCompativel) {
          return {
            ...item,
            funcionarioId: null,
            funcionarioNome: null,
            status: "possivel" as const,
            candidatoId: Number(funcionario.id),
            candidatoNome: funcionario.nome,
            scoreCandidato: 1,
          };
        }

        return {
          ...item,
          funcionarioId: Number(funcionario.id),
          funcionarioNome: funcionario.nome,
          status: "ok" as const,
          candidatoId: null,
          candidatoNome: null,
          scoreCandidato: 1,
        };
      });

      return mudou ? { ...prev, itens } : prev;
    });
  }, [
    importacaoSemana.etapa,
    funcionariosDaCidade,
    funcionariosImportaveis,
    lojaId,
  ]);

  // Retorno explícito após cadastrar um funcionário a partir da conferência semanal.
  // O vínculo usa o item original da importação + o ID retornado pelo cadastro,
  // então não depende de o nome digitado ficar 100% idêntico ao nome do relatório.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (importacaoSemana.etapa !== "conferencia") return;
    if (funcionariosDaCidade.length === 0) return;

    const raw = window.sessionStorage.getItem(CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY);
    if (!raw) return;

    try {
      const concluido = JSON.parse(raw);
      if (concluido?.origem !== "importacao-semanal") return;
      if (Number(concluido?.lojaId || 0) !== Number(lojaId)) return;

      const funcionarioId = Number(concluido?.funcionarioId || 0);
      if (!funcionarioId) return;

      const funcionario = funcionariosDaCidade.find(
        (item: any) => Number(item.id) === funcionarioId
      );
      if (!funcionario) return;

      const itemAlvo = importacaoSemana.itens.find((item) => {
        if (concluido?.itemId && item.id === concluido.itemId) return true;
        return (
          item.status !== "ok" &&
          item.status !== "ignorado" &&
          normalizarNomeImportacao(item.nomeRelatorio) ===
            normalizarNomeImportacao(String(concluido?.nomeRelatorio || ""))
        );
      });
      if (!itemAlvo) return;

      const funcaoCompativel =
        itemAlvo.funcaoRelatorio === "mecanico"
          ? funcionario.funcao === "mecanico"
          : funcionario.funcao === "vendedor" ||
            (funcionario.funcao === "gerente" &&
              (Number(lojaId) === 3 ||
                Number(lojaId) === 4 ||
                Number(lojaId) === 6));

      setImportacaoSemana((prev) => ({
        ...prev,
        itens: prev.itens.map((item) => {
          const mesmoItem = concluido?.itemId
            ? item.id === concluido.itemId
            : item.id === itemAlvo.id;
          if (!mesmoItem) return item;

          if (!funcaoCompativel) {
            return {
              ...item,
              funcionarioId: null,
              funcionarioNome: null,
              status: "possivel" as const,
              candidatoId: funcionarioId,
              candidatoNome: funcionario.nome,
              scoreCandidato: 1,
            };
          }

          return {
            ...item,
            funcionarioId,
            funcionarioNome: funcionario.nome,
            status: "ok" as const,
            candidatoId: null,
            candidatoNome: null,
            scoreCandidato: 1,
          };
        }),
      }));

      if (funcaoCompativel) {
        salvarAliasImportacao(lojaId, itemAlvo.nomeRelatorio, funcionarioId);
      }

      window.sessionStorage.removeItem(CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY);
      window.sessionStorage.removeItem(CADASTRO_RETORNO_FOLHA_STORAGE_KEY);
    } catch (error) {
      console.error("Erro ao concluir retorno do cadastro para a importação:", error);
      window.sessionStorage.removeItem(CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY);
    }
  }, [
    importacaoSemana.etapa,
    importacaoSemana.itens,
    funcionariosDaCidade,
    lojaId,
  ]);

  const funcionariosAusentesNoRelatorio = useMemo(() => {
    if (importacaoSemana.etapa !== "conferencia") return [] as any[];

    const idsEncontrados = new Set(
      importacaoSemana.itens
        .filter((item) => item.status === "ok" && item.funcionarioId)
        .map((item) => Number(item.funcionarioId))
    );

    return funcionariosImportaveis.filter(
      (funcionario: any) => !idsEncontrados.has(Number(funcionario.id))
    );
  }, [importacaoSemana.etapa, importacaoSemana.itens, funcionariosImportaveis]);

  const funcionariosAusentesNoPdfAdiantamento = useMemo(() => {
    if (importacaoAdiantamento.etapa !== "conferencia") return [] as LinhaComQuadrante[];

    const idsEncontrados = new Set(
      importacaoAdiantamento.itens
        .filter((item) => item.status === "ok" && item.funcionarioId)
        .map((item) => Number(item.funcionarioId))
    );

    // Supervisor já é um quadrante explicitamente PJ e não deve gerar alerta
    // por não constar no recibo de adiantamento. Demais casos PJ podem ser
    // simplesmente mantidos como estão até adicionarmos o campo CLT/PJ no cadastro.
    return linhas.filter(
      (linha) =>
        linha.quadrante !== "supervisor_pj" &&
        linha.quadrante !== "supervisora_consultores_pj" &&
        !idsEncontrados.has(Number(linha.funcionarioId))
    );
  }, [
    importacaoAdiantamento.etapa,
    importacaoAdiantamento.itens,
    linhas,
  ]);


  const funcionariosAusentesNoPdfHolerite = useMemo(() => {
    if (importacaoHolerite.etapa !== "conferencia") return [] as LinhaComQuadrante[];

    const idsEncontrados = new Set(
      importacaoHolerite.itens
        .filter((item) => item.status === "ok" && item.funcionarioId)
        .map((item) => Number(item.funcionarioId))
    );

    // Supervisor PJ não recebe folha CLT. Demais vínculos PJ podem ser mantidos
    // sem alteração até adicionarmos o campo CLT/PJ no cadastro.
    return linhas.filter(
      (linha) =>
        linha.quadrante !== "supervisor_pj" &&
        linha.quadrante !== "supervisora_consultores_pj" &&
        !idsEncontrados.has(Number(linha.funcionarioId))
    );
  }, [
    importacaoHolerite.etapa,
    importacaoHolerite.itens,
    linhas,
  ]);

  useEffect(() => {
    if (importacaoRestaurada || typeof window === "undefined") return;

    setImportacaoRestaurada(true);

    try {
      const raw = window.sessionStorage.getItem(IMPORT_PENDENTE_STORAGE_KEY);
      if (!raw) return;

      const pendente = JSON.parse(raw);
      window.sessionStorage.removeItem(IMPORT_PENDENTE_STORAGE_KEY);

      if (pendente?.selectedLoja) setSelectedLoja(String(pendente.selectedLoja));
      if (pendente?.ano) setAno(Number(pendente.ano));
      if (pendente?.mes) setMes(Number(pendente.mes));
      if (pendente?.importacao) {
        setImportacaoSemana({
          ...pendente.importacao,
          open: true,
          etapa: "conferencia",
        });
      }
    } catch (err) {
      console.error("Erro ao restaurar importação pendente:", err);
    }
  }, [importacaoRestaurada]);

  useEffect(() => {
    if (importacaoAdiantamentoRestaurada || typeof window === "undefined") return;

    setImportacaoAdiantamentoRestaurada(true);

    try {
      const raw = window.sessionStorage.getItem(
        IMPORT_ADIANT_PENDENTE_STORAGE_KEY
      );
      if (!raw) return;

      const pendente = JSON.parse(raw);
      window.sessionStorage.removeItem(IMPORT_ADIANT_PENDENTE_STORAGE_KEY);

      if (pendente?.selectedLoja) setSelectedLoja(String(pendente.selectedLoja));
      if (pendente?.ano) setAno(Number(pendente.ano));
      if (pendente?.mes) setMes(Number(pendente.mes));
      if (pendente?.importacao) {
        setImportacaoAdiantamento({
          ...pendente.importacao,
          open: true,
          etapa: "conferencia",
        });
      }
    } catch (err) {
      console.error("Erro ao restaurar importação de adiantamento:", err);
    }
  }, [importacaoAdiantamentoRestaurada]);

  useEffect(() => {
    if (importacaoHoleriteRestaurada || typeof window === "undefined") return;

    setImportacaoHoleriteRestaurada(true);

    try {
      const raw = window.sessionStorage.getItem(
        IMPORT_HOLERITE_PENDENTE_STORAGE_KEY
      );
      if (!raw) return;

      const pendente = JSON.parse(raw);
      window.sessionStorage.removeItem(IMPORT_HOLERITE_PENDENTE_STORAGE_KEY);

      if (pendente?.selectedLoja) setSelectedLoja(String(pendente.selectedLoja));
      if (pendente?.ano) setAno(Number(pendente.ano));
      if (pendente?.mes) setMes(Number(pendente.mes));
      if (pendente?.importacao) {
        setImportacaoHolerite({
          ...pendente.importacao,
          open: true,
          etapa: "conferencia",
        });
      }
    } catch (err) {
      console.error("Erro ao restaurar importação de holerite:", err);
    }
  }, [importacaoHoleriteRestaurada]);

  // Mantém a conferência do Holerite sincronizada com o cadastro de funcionários.
  // 1) Se o cadastro acabou de nascer a partir desta tela, usa o ID retornado pelo RH.
  // 2) Se o funcionário já foi cadastrado e o nome bate exatamente, resolve a
  //    divergência automaticamente. Isso também corrige conferências que ficaram
  //    abertas antes desta melhoria.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (importacaoHolerite.etapa !== "conferencia") return;

    const candidatos = linhas.filter(
      (linha) =>
        linha.quadrante !== "supervisor_pj" &&
        linha.quadrante !== "supervisora_consultores_pj"
    );

    if (candidatos.length === 0) return;

    const rawConcluido = window.sessionStorage.getItem(
      CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY
    );

    if (rawConcluido) {
      try {
        const concluido = JSON.parse(rawConcluido);

        if (
          concluido?.origem === "importacao-holerite" &&
          Number(concluido?.lojaId || 0) === Number(lojaId)
        ) {
          const funcionarioId = Number(concluido?.funcionarioId || 0);
          const funcionario = candidatos.find(
            (linha) => Number(linha.funcionarioId) === funcionarioId
          );

          const itemAlvo = importacaoHolerite.itens.find((item) => {
            if (concluido?.itemId && item.id === concluido.itemId) return true;
            return (
              item.status !== "ok" &&
              item.status !== "ignorado" &&
              normalizarNomeImportacao(item.nomePdf) ===
                normalizarNomeImportacao(String(concluido?.nomePdf || ""))
            );
          });

          if (funcionarioId && funcionario && itemAlvo) {
            setImportacaoHolerite((prev) => ({
              ...prev,
              itens: prev.itens.map((item) =>
                item.id === itemAlvo.id
                  ? {
                      ...item,
                      status: "ok" as const,
                      funcionarioId,
                      funcionarioNome: funcionario.nome,
                      candidatoId: null,
                      candidatoNome: null,
                      scoreCandidato: 1,
                    }
                  : item
              ),
            }));

            salvarAliasImportacao(lojaId, itemAlvo.nomePdf, funcionarioId);
            window.sessionStorage.removeItem(CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY);
            window.sessionStorage.removeItem(CADASTRO_RETORNO_FOLHA_STORAGE_KEY);
            return;
          }
        }
      } catch (error) {
        console.error("Erro ao concluir retorno do cadastro para o Holerite:", error);
        window.sessionStorage.removeItem(CADASTRO_CONCLUIDO_FOLHA_STORAGE_KEY);
      }
    }

    // Também resolve automaticamente nomes exatos que já foram cadastrados enquanto
    // esta conferência estava aberta. Só aceita nome canônico único (ou alias já salvo),
    // evitando vincular silenciosamente pessoas parecidas.
    const aliases = lerAliasesImportacao();
    const resolucoes = new Map<string, LinhaComQuadrante>();

    for (const item of importacaoHolerite.itens) {
      if (item.status === "ok" || item.status === "ignorado") continue;

      const chaveAlias = `${lojaId}:${normalizarTextoImportacao(item.nomePdf)}`;
      const aliasId = aliases[chaveAlias];
      const porAlias = aliasId
        ? candidatos.find(
            (linha) => Number(linha.funcionarioId) === Number(aliasId)
          )
        : null;

      const nomeCanonico = normalizarNomeImportacao(item.nomePdf);
      const exatos = candidatos.filter(
        (linha) => normalizarNomeImportacao(linha.nome) === nomeCanonico
      );
      const exatoUnico = exatos.length === 1 ? exatos[0] : null;
      const escolhido = porAlias || exatoUnico;

      if (escolhido) {
        resolucoes.set(item.id, escolhido);
      }
    }

    if (resolucoes.size === 0) return;

    setImportacaoHolerite((prev) => ({
      ...prev,
      itens: prev.itens.map((item) => {
        const funcionario = resolucoes.get(item.id);
        if (!funcionario) return item;

        return {
          ...item,
          status: "ok" as const,
          funcionarioId: Number(funcionario.funcionarioId),
          funcionarioNome: funcionario.nome,
          candidatoId: null,
          candidatoNome: null,
          scoreCandidato: 1,
        };
      }),
    }));

    for (const [itemId, funcionario] of resolucoes.entries()) {
      const item = importacaoHolerite.itens.find((row) => row.id === itemId);
      if (item) {
        salvarAliasImportacao(
          lojaId,
          item.nomePdf,
          Number(funcionario.funcionarioId)
        );
      }
    }
  }, [importacaoHolerite.etapa, importacaoHolerite.itens, linhas, lojaId]);

  function garantirCompetenciaAberta() {
    if (!mesFechado) return true;
    setBloqueioAvisoOpen(true);
    return false;
  }

  async function fecharMesAtual() {
    if (!podeGerenciarFechamento || mesFechado) return;

    const nomeLoja = LOJAS.find((loja) => loja.id === lojaId)?.nome || `Loja ${lojaId}`;
    const nomeMes = new Date(ano, mes - 1, 1).toLocaleDateString("pt-BR", {
      month: "long",
      year: "numeric",
    });

    const confirmar = window.confirm(
      `Fechar ${nomeMes} de ${nomeLoja}?\n\nDepois do fechamento, valores, premiações, vales, observações e importações ficarão bloqueados até a competência ser reaberta com senha.`
    );

    if (!confirmar) return;

    try {
      setErroFechamento("");
      await fecharMesMutation.mutateAsync({ lojaId, ano, mes });
      setCellEditor((prev) => ({ ...prev, open: false }));
      setPremioEditor((prev) => ({ ...prev, open: false }));
      setObsEditor((prev) => ({ ...prev, open: false }));
      setValeEditor((prev) => ({ ...prev, open: false }));
      setNegativoEditor({ open: false, linha: null });
      setRegraSemanaEditor({ open: false, linha: null, semana: null });
      setImportacaoSemana((prev) => ({ ...prev, open: false }));
      setImportacaoAdiantamento((prev) => ({ ...prev, open: false }));
      setImportacaoHolerite((prev) => ({ ...prev, open: false }));
    } catch (err: any) {
      setErroFechamento(err?.message || "Não foi possível fechar a competência.");
    }
  }

  async function confirmarReaberturaMes() {
    if (!senhaReabertura.trim()) {
      setErroFechamento("Informe sua senha para reabrir a competência.");
      return;
    }

    try {
      setErroFechamento("");
      await reabrirMesMutation.mutateAsync({
        lojaId,
        ano,
        mes,
        password: senhaReabertura,
      });
    } catch (err: any) {
      setErroFechamento(
        err?.message || "Senha inválida ou não foi possível reabrir a competência."
      );
    }
  }

  async function ativarSem5Competencia() {
    if (!garantirCompetenciaAberta()) return;
    if (!usaMetaSemanal(lojaId, ano, mes) || sem5Ativa) return;

    const confirmar = window.confirm(
      `Adicionar a SEM5 em ${String(mes).padStart(2, "0")}/${ano}?\n\nEla ficará disponível somente nesta competência e poderá receber o quinto relatório semanal.`
    );
    if (!confirmar) return;

    try {
      await ativarSem5Mutation.mutateAsync({ lojaId, ano, mes });
    } catch (error: any) {
      console.error("Erro ao ativar SEM5:", error);
      alert(error?.message || "Não foi possível adicionar a SEM5.");
    }
  }

  async function desativarSem5Competencia() {
    if (!garantirCompetenciaAberta()) return;
    if (!usaMetaSemanal(lojaId, ano, mes) || !sem5Ativa) return;

    const confirmar = window.confirm(
      `Remover a SEM5 de ${String(mes).padStart(2, "0")}/${ano}?

A remoção só será permitida se a quinta semana estiver sem lançamentos.`
    );
    if (!confirmar) return;

    try {
      await desativarSem5Mutation.mutateAsync({ lojaId, ano, mes });
    } catch (error: any) {
      console.error("Erro ao desativar SEM5:", error);
      alert(
        error?.message ||
          "Não foi possível remover a SEM5. Verifique se existem lançamentos na quinta semana."
      );
    }
  }

  function openImportacaoSemana(semana: SemanaImportacao) {
    if (!garantirCompetenciaAberta()) return;
    if (semana === 5 && !sem5Ativa) return;

    const importacaoSemanalPermitida = usaMetaSemanal(lojaId, ano, mes);
    const importacaoMensalFlorianopolis = lojaId === 4 && usaMetaMensal(lojaId, ano, mes);

    if (!importacaoSemanalPermitida && !importacaoMensalFlorianopolis) return;

    // Florianópolis usa um único campo mensal. Internamente ele continua
    // armazenado em sem1, então a importação mensal grava nesse campo.
    setImportacaoSemana(
      criarImportacaoInicial(importacaoMensalFlorianopolis ? 1 : semana)
    );
  }

  function fecharImportacaoSemana() {
    setImportacaoSemana((prev) => ({ ...prev, open: false }));
  }

  async function processarArquivoImportacao(file: File | null) {
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setImportacaoSemana((prev) => ({
        ...prev,
        erro: "Selecione um arquivo Excel no formato .xlsx.",
      }));
      return;
    }

    setImportacaoSemana((prev) => ({
      ...prev,
      etapa: "lendo",
      arquivoNome: file.name,
      erro: "",
      mensagem: "",
    }));

    try {
      const rows = (await readSheet(file)) as unknown[][];
      const extraido = extrairDadosRelatorioSemanal(rows);

      if (extraido.itens.length === 0) {
        throw new Error(
          "Não encontrei os blocos VENDA/MECÂNICA com a coluna LIQ. S/ PNEUS."
        );
      }

      const aliases = lerAliasesImportacao();
      const itens: ItemRelatorioImportacao[] = extraido.itens.map((item, index) => {
        const chaveAlias = `${lojaId}:${normalizarTextoImportacao(item.nomeRelatorio)}`;
        const aliasId = aliases[chaveAlias];

        const candidatosFuncao = funcionariosImportaveis.filter(
          (funcionario: any) => {
            if (item.funcaoRelatorio === "mecanico") {
              return funcionario.funcao === "mecanico";
            }

            if (item.funcaoRelatorio === "vendedor") {
              if (funcionario.funcao === "vendedor") return true;

              // No relatório, gerente aparece dentro do bloco VENDA.
              if (
                funcionario.funcao === "gerente" &&
                (Number(lojaId) === 3 || Number(lojaId) === 4 || Number(lojaId) === 6)
              ) {
                return true;
              }
            }

            return false;
          }
        );

        // Alias já confirmado pelo usuário deve continuar valendo mesmo se o
        // funcionário aparecer em outro bloco do relatório (VENDA/MECÂNICA).
        const porAlias = aliasId
          ? funcionariosImportaveis.find((f: any) => Number(f.id) === Number(aliasId))
          : null;

        const nomeCanonico = normalizarNomeImportacao(item.nomeRelatorio);
        const exatosMesmoNome = funcionariosDaCidade.filter(
          (funcionario: any) =>
            normalizarNomeImportacao(funcionario.nome) === nomeCanonico
        );
        const exatoQualquerFuncao =
          exatosMesmoNome.length === 1 ? exatosMesmoNome[0] : null;

        const exato = candidatosFuncao.find(
          (funcionario: any) =>
            normalizarNomeImportacao(funcionario.nome) === nomeCanonico
        );

        const escolhido = porAlias || exato;

        if (escolhido) {
          return {
            id: `${item.funcaoRelatorio}-${index}-${normalizarTextoImportacao(item.nomeRelatorio)}`,
            nomeRelatorio: item.nomeRelatorio,
            funcaoRelatorio: item.funcaoRelatorio,
            valor: item.valor,
            funcionarioId: Number(escolhido.id),
            funcionarioNome: escolhido.nome,
            status: "ok" as const,
            candidatoId: null,
            candidatoNome: null,
            scoreCandidato: 1,
          };
        }

        // Se o nome é exatamente o mesmo na mesma cidade, nunca oferecemos
        // cadastrar outra pessoa. Se ele já é Vendedor/Mecânico, podemos apenas
        // vincular o bloco semanal. Se vem de Recepção/Salário Fixo, a conferência
        // direciona para “Trocar função” antes de permitir a importação.
        if (exatoQualquerFuncao) {
          return {
            id: `${item.funcaoRelatorio}-${index}-${normalizarTextoImportacao(item.nomeRelatorio)}`,
            nomeRelatorio: item.nomeRelatorio,
            funcaoRelatorio: item.funcaoRelatorio,
            valor: item.valor,
            funcionarioId: null,
            funcionarioNome: null,
            status: "possivel" as const,
            candidatoId: Number(exatoQualquerFuncao.id),
            candidatoNome: exatoQualquerFuncao.nome,
            scoreCandidato: 1,
          };
        }

        const candidatosOrdenados = candidatosFuncao
          .map((funcionario: any) => ({
            funcionario,
            score: scoreNomesImportacao(item.nomeRelatorio, funcionario.nome),
          }))
          .sort((a, b) => b.score - a.score);

        const candidatosQualquerFuncaoOrdenados = funcionariosDaCidade
          .map((funcionario: any) => ({
            funcionario,
            score: scoreNomesImportacao(item.nomeRelatorio, funcionario.nome),
          }))
          .sort((a, b) => b.score - a.score);

        const melhorCompativel = candidatosOrdenados[0];
        const melhorQualquerFuncao = candidatosQualquerFuncaoOrdenados[0];
        const segundoQualquerFuncao = candidatosQualquerFuncaoOrdenados[1];

        // Para troca de função, aceitamos também nomes em que o relatório acrescentou
        // ou retirou um sobrenome (ex.: "LEONARDO APOLINARIO" x
        // "LEONARDO APOLINARIO COSTA"). Nunca vinculamos automaticamente: mostramos
        // o cadastro encontrado para o usuário confirmar a troca. A diferença mínima
        // para o segundo candidato evita sugerir uma pessoa quando o nome é ambíguo.
        const melhorQualquerFuncaoSeguro =
          melhorQualquerFuncao &&
          melhorQualquerFuncao.score >= 0.6 &&
          (!segundoQualquerFuncao ||
            melhorQualquerFuncao.score - segundoQualquerFuncao.score >= 0.15)
            ? melhorQualquerFuncao
            : null;

        const melhor =
          melhorCompativel && melhorCompativel.score >= 0.55
            ? melhorCompativel
            : melhorQualquerFuncaoSeguro;
        const ehPossivel = !!melhor;

        return {
          id: `${item.funcaoRelatorio}-${index}-${normalizarTextoImportacao(item.nomeRelatorio)}`,
          nomeRelatorio: item.nomeRelatorio,
          funcaoRelatorio: item.funcaoRelatorio,
          valor: item.valor,
          funcionarioId: null,
          funcionarioNome: null,
          status: ehPossivel ? "possivel" : "nao_cadastrado",
          candidatoId: ehPossivel ? Number(melhor?.funcionario.id) : null,
          candidatoNome: ehPossivel ? melhor?.funcionario.nome ?? null : null,
          scoreCandidato: ehPossivel ? Number(melhor?.score || 0) : 0,
        };
      });

      setImportacaoSemana((prev) => ({
        ...prev,
        etapa: "conferencia",
        periodo: extraido.periodo,
        cidadeRelatorio: extraido.cidadeRelatorio,
        itens,
        erro: "",
      }));
    } catch (err: any) {
      setImportacaoSemana((prev) => ({
        ...prev,
        etapa: "arquivo",
        erro: err?.message || "Não foi possível ler o relatório.",
      }));
    }
  }

  function funcionariosSelecionaveisParaItem(item: ItemRelatorioImportacao) {
    return funcionariosImportaveis
      .filter((funcionario: any) => {
        if (item.funcaoRelatorio === "mecanico") {
          return funcionario.funcao === "mecanico";
        }

        if (item.funcaoRelatorio === "vendedor") {
          if (funcionario.funcao === "vendedor") return true;

          return (
            funcionario.funcao === "gerente" &&
            (Number(lojaId) === 3 || Number(lojaId) === 4 || Number(lojaId) === 6)
          );
        }

        return false;
      })
      .slice()
      .sort((a: any, b: any) =>
        String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR")
      );
  }

  function vincularItemImportacao(itemId: string, funcionarioId: number) {
    const funcionario = funcionariosImportaveis.find(
      (f: any) => Number(f.id) === Number(funcionarioId)
    );
    if (!funcionario) return;

    setImportacaoSemana((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId
          ? {
              ...item,
              status: "ok",
              funcionarioId: Number(funcionario.id),
              funcionarioNome: funcionario.nome,
              candidatoId: null,
              candidatoNome: null,
              scoreCandidato: 1,
            }
          : item
      ),
    }));

    const item = importacaoSemana.itens.find((row) => row.id === itemId);
    if (item) {
      salvarAliasImportacao(lojaId, item.nomeRelatorio, Number(funcionario.id));
    }
  }

  function resolverConflitoFuncaoImportacao(
    funcionarioId: number,
    funcaoEscolhida: FuncaoImportacao
  ) {
    const funcionario = funcionariosImportaveis.find(
      (f: any) => Number(f.id) === Number(funcionarioId)
    );
    if (!funcionario) return;

    setImportacaoSemana((prev) => ({
      ...prev,
      erro: "",
      itens: prev.itens.map((item) => {
        const idEfetivo = Number(item.funcionarioId || item.candidatoId || 0);
        if (idEfetivo !== Number(funcionarioId)) return item;

        if (item.funcaoRelatorio === funcaoEscolhida) {
          return {
            ...item,
            status: "ok" as const,
            funcionarioId: Number(funcionario.id),
            funcionarioNome: funcionario.nome,
            candidatoId: null,
            candidatoNome: null,
            scoreCandidato: 1,
          };
        }

        return {
          ...item,
          status: "ignorado" as const,
          funcionarioId: null,
          funcionarioNome: null,
          candidatoId: null,
          candidatoNome: null,
        };
      }),
    }));

    const itemEscolhido = importacaoSemana.itens.find((item) => {
      const idEfetivo = Number(item.funcionarioId || item.candidatoId || 0);
      return (
        idEfetivo === Number(funcionarioId) &&
        item.funcaoRelatorio === funcaoEscolhida
      );
    });

    if (itemEscolhido) {
      salvarAliasImportacao(lojaId, itemEscolhido.nomeRelatorio, Number(funcionario.id));
    }
  }

  function ignorarItemImportacao(itemId: string) {
    setImportacaoSemana((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId
          ? {
              ...item,
              status: "ignorado",
              funcionarioId: null,
              funcionarioNome: null,
            }
          : item
      ),
    }));
  }

  function salvarImportacaoPendente() {
    if (typeof window === "undefined") return;

    window.sessionStorage.setItem(
      IMPORT_PENDENTE_STORAGE_KEY,
      JSON.stringify({
        selectedLoja,
        ano,
        mes,
        importacao: importacaoSemana,
      })
    );
  }

  function candidatoImportacaoPorId(item: ItemRelatorioImportacao) {
    if (!item.candidatoId) return null;
    return (
      funcionariosDaCidade.find(
        (funcionario: any) => Number(funcionario.id) === Number(item.candidatoId)
      ) || null
    );
  }

  function itemExigeTrocaFuncao(item: ItemRelatorioImportacao) {
    if (item.status !== "possivel" || !item.candidatoId) return false;
    const candidato = candidatoImportacaoPorId(item);
    if (!candidato) return false;

    return !funcionariosImportaveis.some(
      (funcionario: any) => Number(funcionario.id) === Number(candidato.id)
    );
  }

  function irParaTrocarFuncaoExistente(item: ItemRelatorioImportacao) {
    const funcionario = candidatoImportacaoPorId(item);
    if (!funcionario || typeof window === "undefined") return;

    salvarImportacaoPendente();
    window.sessionStorage.setItem(
      "folha-funcionario-abrir-id",
      String(funcionario.id)
    );
    window.sessionStorage.setItem(
      "folha-funcionario-abrir-loja-id",
      String(lojaId)
    );
    window.sessionStorage.setItem(
      "folha-troca-funcao-sugerida-v1",
      JSON.stringify({
        novaFuncao: item.funcaoRelatorio,
        funcionarioId: Number(funcionario.id),
        lojaId,
        ano,
        mes,
      })
    );

    irParaFuncionariosDaFolha(setLocation);
  }

  function irParaCadastrarFuncionario(item: ItemRelatorioImportacao) {
    if (typeof window !== "undefined") {
      salvarImportacaoPendente();

      window.sessionStorage.setItem(
        CADASTRO_RETORNO_FOLHA_STORAGE_KEY,
        JSON.stringify({
          origem: "importacao-semanal",
          itemId: item.id,
          nomeRelatorio: item.nomeRelatorio,
          funcaoRelatorio: item.funcaoRelatorio,
          lojaId,
          ano,
          mes,
          semana: importacaoSemana.semana,
        })
      );

      window.sessionStorage.setItem(
        "folha-cadastro-sugerido",
        JSON.stringify({
          nome: item.nomeRelatorio,
          funcao: item.funcaoRelatorio,
          lojaId,
        })
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  function irParaCadastroExistente(funcionario: any) {
    if (typeof window !== "undefined") {
      salvarImportacaoPendente();
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-id",
        String(funcionario.id)
      );
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-loja-id",
        String(lojaId)
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  async function confirmarImportacaoSemana() {
    if (!garantirCompetenciaAberta()) return;

    const itensValidos = importacaoSemana.itens
      .map((item) => {
        const funcionarioIdEfetivo = Number(
          item.funcionarioId ||
            (item.status === "possivel" && Number(item.scoreCandidato) === 1
              ? item.candidatoId
              : 0)
        );

        if (item.status === "ignorado" || !funcionarioIdEfetivo) return null;
        if (item.status !== "ok" && !(item.status === "possivel" && Number(item.scoreCandidato) === 1)) {
          return null;
        }

        const funcionario = funcionariosImportaveis.find(
          (f: any) => Number(f.id) === funcionarioIdEfetivo
        );
        if (!funcionario) return null;

        return {
          ...item,
          funcionarioId: funcionarioIdEfetivo,
          funcionarioNome: funcionario.nome,
        };
      })
      .filter(Boolean) as Array<ItemRelatorioImportacao & { funcionarioId: number }>;

    if (itensValidos.length === 0) {
      setImportacaoSemana((prev) => ({
        ...prev,
        erro: "Nenhum funcionário está pronto para importar.",
      }));
      return;
    }

    setImportacaoSemana((prev) => ({
      ...prev,
      etapa: "importando",
      erro: "",
    }));

    const semana = importacaoSemana.semana;
    const semanaPersistida = semanaPersistenciaVisual(semana);
    const campoSemana = campoLiquidezSemanaVisual(semana);
    const campoPercentualSemana = campoPercentualSemanaVisual(semana);
    const campoComissaoSemana = campoComissaoSemanaVisual(semana);
    const campoFuncaoSemana = `funcaoSemana${semana}`;
    const campoComposicaoSemana = `composicaoSemana${semana}`;

    const gruposPorFuncionario = new Map<number, typeof itensValidos>();
    for (const item of itensValidos) {
      const grupo = gruposPorFuncionario.get(Number(item.funcionarioId)) || [];
      grupo.push(item);
      gruposPorFuncionario.set(Number(item.funcionarioId), grupo);
    }

    try {
      const atualizacoes = Array.from(gruposPorFuncionario.entries()).map(
        ([funcionarioId, itensFuncionario]) => {
          const currentLine = linhas.find(
            (linha) => Number(linha.funcionarioId) === Number(funcionarioId)
          );

          if (!currentLine) {
            throw new Error(
              `Funcionário ${itensFuncionario[0]?.funcionarioNome || itensFuncionario[0]?.nomeRelatorio || funcionarioId} não encontrado na folha.`
            );
          }

          // Protege semanas antigas que ainda não tinham histórico explícito de função.
          const funcaoAtualCadastro =
            currentLine.funcao === "vendedor" || currentLine.funcao === "mecanico"
              ? (currentLine.funcao as FuncaoSemanaComissao)
              : null;

          const backfillFuncoes = funcaoAtualCadastro
            ? ([1, 2, 3, 4] as const)
                .filter(
                  (semanaAnterior) =>
                    semanaAnterior < semana &&
                    Number((currentLine as any)[`sem${semanaAnterior}`] || 0) > 0 &&
                    !(currentLine as any)[`funcaoSemana${semanaAnterior}`] &&
                    getComposicaoSemana(currentLine, semanaAnterior).length <= 1
                )
                .map((semanaAnterior) => ({
                  funcionarioId,
                  lojaId,
                  ano,
                  mes,
                  semana: semanaAnterior,
                  funcaoSemana: funcaoAtualCadastro,
                  composicaoSemana: [
                    {
                      funcao: funcaoAtualCadastro,
                      liquidez: Number((currentLine as any)[`sem${semanaAnterior}`] || 0),
                      percentual: Number((currentLine as any)[`perc${semanaAnterior}`] || 0),
                      comissao: Number((currentLine as any)[`com${semanaAnterior}`] || 0),
                    },
                  ],
                  liquidez: Number((currentLine as any)[`sem${semanaAnterior}`] || 0),
                  percentualComissao: Number(
                    (currentLine as any)[`perc${semanaAnterior}`] || 0
                  ),
                  valorComissao: Number(
                    (currentLine as any)[`com${semanaAnterior}`] || 0
                  ),
                  ultimaAlteracaoPor: usuarioLogado,
                  ultimaAlteracaoEm: new Date(),
                }))
            : [];

          // O mesmo funcionário pode aparecer em VENDA e MECÂNICA na mesma semana.
          // Cada parcela é calculada isoladamente pela regra da própria função e só
          // depois somamos liquidez e comissão para exibir uma única célula semanal.
          const componentes: ComponenteFuncaoSemana[] = itensFuncionario.map((item) => {
            const funcaoComponente = item.funcaoRelatorio as FuncaoSemanaComissao;
            const liquidezComponente = Number(item.valor || 0);
            const metaComponente = findMetaForFuncionario({
              funcionarioNome: currentLine.nome,
              funcao: funcaoComponente,
              cidade: selectedLoja,
              tipoMeta: currentLine.tipoMeta,
            });

            const calculoComponente = computeFolhaLinha({
              meta: metaComponente,
              funcao: funcaoComponente,
              cidade: selectedLoja,
              funcionarioNome: currentLine.nome,
              tipoMeta: currentLine.tipoMeta,
              sem1: semana === 1 || semana === 5 ? liquidezComponente : 0,
              sem2: semana === 2 ? liquidezComponente : 0,
              sem3: semana === 3 ? liquidezComponente : 0,
              sem4: semana === 4 ? liquidezComponente : 0,
              percManual1: null,
              percManual2: null,
              percManual3: null,
              percManual4: null,
              premiacoesManuais: [],
              vales: [],
              aluguel: 0,
              inss: 0,
              adiant: 0,
              holerite: 0,
            });

            const percentual = Number(
              semana === 1 || semana === 5
                ? calculoComponente.perc1
                : semana === 2
                ? calculoComponente.perc2
                : semana === 3
                ? calculoComponente.perc3
                : calculoComponente.perc4
            );

            const comissao = Number(
              semana === 1 || semana === 5
                ? calculoComponente.com1
                : semana === 2
                ? calculoComponente.com2
                : semana === 3
                ? calculoComponente.com3
                : calculoComponente.com4
            );

            return {
              funcao: funcaoComponente,
              liquidez: liquidezComponente,
              percentual,
              comissao,
            };
          });

          const componentesOrdenados = [...componentes].sort((a, b) => {
            const ordem: Record<FuncaoSemanaComissao, number> = {
              mecanico: 1,
              vendedor: 2,
            };
            return ordem[a.funcao] - ordem[b.funcao];
          });

          const totalLiquidezSemana = Number(
            componentesOrdenados
              .reduce((acc, item) => acc + Number(item.liquidez || 0), 0)
              .toFixed(2)
          );
          const totalComissaoSemana = Number(
            componentesOrdenados
              .reduce((acc, item) => acc + Number(item.comissao || 0), 0)
              .toFixed(2)
          );
          const funcoesUnicas = Array.from(
            new Set(componentesOrdenados.map((item) => item.funcao))
          );
          const funcaoSemanaPersistida =
            funcoesUnicas.length === 1 ? funcoesUnicas[0] : null;
          const percentualSemanaPersistido =
            componentesOrdenados.length === 1
              ? Number(componentesOrdenados[0].percentual || 0)
              : 0;

          const updatedLine = {
            ...currentLine,
            [campoSemana]: totalLiquidezSemana,
            [campoFuncaoSemana]: funcaoSemanaPersistida,
            [campoComposicaoSemana]: componentesOrdenados,
            [campoPercentualSemana]: percentualSemanaPersistido,
            [campoComissaoSemana]: totalComissaoSemana,
          } as LinhaComQuadrante;

          for (const historico of backfillFuncoes) {
            (updatedLine as any)[`funcaoSemana${historico.semana}`] = historico.funcaoSemana;
            (updatedLine as any)[`composicaoSemana${historico.semana}`] =
              historico.composicaoSemana;
          }

          updatedLine.totalLiquidez =
            Number(updatedLine.sem1 || 0) +
            Number(updatedLine.sem2 || 0) +
            Number(updatedLine.sem3 || 0) +
            Number(updatedLine.sem4 || 0) +
            Number((updatedLine as any).sem5Extra || 0);

          updatedLine.totalComissao =
            Number(updatedLine.com1 || 0) +
            Number(updatedLine.com2 || 0) +
            Number(updatedLine.com3 || 0) +
            Number(updatedLine.com4 || 0) +
            Number((updatedLine as any).com5Extra || 0);

          const boleto = calcularBoletoAjustado({
            quadrante: updatedLine.quadrante,
            funcao: updatedLine.funcao,
            lojaId,
            funcionarioNome: updatedLine.nome,
            salario: Number(updatedLine.sem1 || 0),
            totalComissao: Number(updatedLine.totalComissao || 0),
            premiacao: Number(updatedLine.premiacao || 0),
            vale: Number(updatedLine.vale || 0),
            aluguel: Number(updatedLine.aluguel || 0),
            inss: Number(updatedLine.inss || 0),
            adiant: Number(updatedLine.adiant || 0),
            holerite: Number(updatedLine.holerite || 0),
            descontoFolhaProporcional:
              updatedLine.descontoFolhaProporcional ?? null,
            boletoOriginal: Number(updatedLine.boleto || 0),
          });

          const mergedLine = {
            ...updatedLine,
            boleto,
          } as LinhaComQuadrante;

          // Nome exato na mesma loja passa a apontar sempre para o mesmo cadastro.
          for (const item of itensFuncionario) {
            salvarAliasImportacao(lojaId, item.nomeRelatorio, funcionarioId);
          }

          return {
            mergedLine,
            backfillFuncoes,
            payload: {
              funcionarioId,
              lojaId,
              ano,
              mes,
              semana: semanaPersistida,
              funcaoSemana: funcaoSemanaPersistida,
              composicaoSemana: componentesOrdenados,
              liquidez: totalLiquidezSemana,
              percentualComissao: percentualSemanaPersistido,
              valorComissao: totalComissaoSemana,
              ultimaAlteracaoPor: usuarioLogado,
              ultimaAlteracaoEm: new Date(),
            },
          };
        }
      );

      setFolhas((prev) => {
        let next = [...prev];

        for (const atualizacao of atualizacoes) {
          const linha = atualizacao.mergedLine;
          const index = next.findIndex(
            (f) =>
              Number(f.funcionarioId) === Number(linha.funcionarioId) &&
              Number(f.loja_id) === Number(lojaId) &&
              Number(f.ano) === Number(ano) &&
              Number(f.mes) === Number(mes)
          );

          if (index >= 0) next[index] = linha;
          else next.push(linha);
        }

        return next;
      });

      await Promise.all(
        atualizacoes.flatMap((atualizacao) => [
          ...atualizacao.backfillFuncoes.map((payloadHistorico) =>
            importFolhaBaseMutation.mutateAsync(payloadHistorico)
          ),
          importFolhaBaseMutation.mutateAsync(atualizacao.payload),
        ])
      );

      await folhaBaseQuery.refetch();
      void resumoSupervisorQuery.refetch();

      setImportacaoSemana((prev) => ({
        ...prev,
        etapa: "sucesso",
        mensagem:
          lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
            ? `${atualizacoes.length} funcionário(s) importado(s) para a Liquidez mensal de Florianópolis.`
            : `${atualizacoes.length} funcionário(s) importado(s) para a SEM${semana}.`,
      }));
    } catch (err: any) {
      console.error("Erro ao importar relatório semanal:", err);
      setImportacaoSemana((prev) => ({
        ...prev,
        etapa: "conferencia",
        erro: err?.message || "Erro ao salvar a importação.",
      }));
    }
  }


  function openImportacaoAdiantamento() {
    if (!garantirCompetenciaAberta()) return;
    setImportacaoAdiantamento(criarImportacaoAdiantamentoInicial());
  }

  function fecharImportacaoAdiantamento() {
    setImportacaoAdiantamento((prev) => ({ ...prev, open: false }));
  }

  async function processarPdfAdiantamento(file: File | null) {
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setImportacaoAdiantamento((prev) => ({
        ...prev,
        erro: "Selecione um arquivo PDF.",
      }));
      return;
    }

    setImportacaoAdiantamento((prev) => ({
      ...prev,
      etapa: "lendo",
      arquivoNome: file.name,
      erro: "",
      mensagem: "",
    }));

    try {
      const extraido = await lerPdfAdiantamento(file);

      if (extraido.itens.length === 0) {
        throw new Error(
          "Não encontrei funcionários com Valor Líquido no PDF de adiantamento."
        );
      }

      const aliases = lerAliasesImportacao();
      const candidatos = linhas.map((linha) => ({
        id: Number(linha.funcionarioId),
        nome: linha.nome,
      }));

      const itens: ItemAdiantamentoPdf[] = extraido.itens.map((item, index) => {
        const chaveAlias = `${lojaId}:${normalizarTextoImportacao(item.nomePdf)}`;
        const aliasId = aliases[chaveAlias];

        const porAlias = aliasId
          ? candidatos.find((funcionario) => Number(funcionario.id) === Number(aliasId))
          : null;

        const nomeCanonico = normalizarNomeImportacao(item.nomePdf);
        const exato = candidatos.find(
          (funcionario) => normalizarNomeImportacao(funcionario.nome) === nomeCanonico
        );

        const escolhido = porAlias || exato;

        if (escolhido) {
          return {
            id: `adiant-${index}-${normalizarTextoImportacao(item.nomePdf)}`,
            pagina: item.pagina,
            nomePdf: item.nomePdf,
            valorLiquido: item.valorLiquido,
            funcionarioId: Number(escolhido.id),
            funcionarioNome: escolhido.nome,
            status: "ok" as const,
            candidatoId: null,
            candidatoNome: null,
            scoreCandidato: 1,
          };
        }

        const candidatosOrdenados = candidatos
          .map((funcionario) => ({
            funcionario,
            score: scoreNomesImportacao(item.nomePdf, funcionario.nome),
          }))
          .sort((a, b) => b.score - a.score);

        const melhor = candidatosOrdenados[0];
        const ehPossivel = !!melhor && melhor.score >= 0.55;

        return {
          id: `adiant-${index}-${normalizarTextoImportacao(item.nomePdf)}`,
          pagina: item.pagina,
          nomePdf: item.nomePdf,
          valorLiquido: item.valorLiquido,
          funcionarioId: null,
          funcionarioNome: null,
          status: ehPossivel ? "possivel" : "nao_cadastrado",
          candidatoId: ehPossivel ? Number(melhor.funcionario.id) : null,
          candidatoNome: ehPossivel ? melhor.funcionario.nome : null,
          scoreCandidato: ehPossivel ? melhor.score : 0,
        };
      });

      setImportacaoAdiantamento((prev) => ({
        ...prev,
        etapa: "conferencia",
        competencia: extraido.competencia,
        competenciaMes: extraido.competenciaMes,
        competenciaAno: extraido.competenciaAno,
        cidadeRelatorio: extraido.cidadeRelatorio,
        itens,
        erro: "",
      }));
    } catch (err: any) {
      console.error("Erro ao ler PDF de adiantamento:", err);
      setImportacaoAdiantamento((prev) => ({
        ...prev,
        etapa: "arquivo",
        erro: err?.message || "Não foi possível ler o PDF de adiantamento.",
      }));
    }
  }

  function vincularItemAdiantamento(itemId: string, funcionarioId: number) {
    const funcionario = linhas.find(
      (linha) => Number(linha.funcionarioId) === Number(funcionarioId)
    );
    if (!funcionario) return;

    setImportacaoAdiantamento((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId
          ? {
              ...item,
              status: "ok",
              funcionarioId: Number(funcionario.funcionarioId),
              funcionarioNome: funcionario.nome,
              candidatoId: null,
              candidatoNome: null,
              scoreCandidato: 1,
            }
          : item
      ),
    }));

    const item = importacaoAdiantamento.itens.find((row) => row.id === itemId);
    if (item) {
      salvarAliasImportacao(lojaId, item.nomePdf, Number(funcionario.funcionarioId));
    }
  }

  function ignorarItemAdiantamento(itemId: string) {
    setImportacaoAdiantamento((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId ? { ...item, status: "ignorado" } : item
      ),
    }));
  }

  function salvarImportacaoAdiantamentoPendente() {
    if (typeof window === "undefined") return;

    window.sessionStorage.setItem(
      IMPORT_ADIANT_PENDENTE_STORAGE_KEY,
      JSON.stringify({
        selectedLoja,
        ano,
        mes,
        importacao: importacaoAdiantamento,
      })
    );
  }

  function irParaCadastrarFuncionarioAdiantamento(item: ItemAdiantamentoPdf) {
    if (typeof window !== "undefined") {
      salvarImportacaoAdiantamentoPendente();
      window.sessionStorage.setItem(
        "folha-cadastro-sugerido",
        JSON.stringify({
          nome: item.nomePdf,
          lojaId,
        })
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  function irParaCadastroExistenteAdiantamento(funcionario: LinhaComQuadrante) {
    if (typeof window !== "undefined") {
      salvarImportacaoAdiantamentoPendente();
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-id",
        String(funcionario.funcionarioId)
      );
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-loja-id",
        String(lojaId)
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  async function confirmarImportacaoAdiantamento() {
    if (!garantirCompetenciaAberta()) return;

    const itensValidos = importacaoAdiantamento.itens.filter(
      (item) => item.status === "ok" && item.funcionarioId
    );

    if (itensValidos.length === 0) {
      setImportacaoAdiantamento((prev) => ({
        ...prev,
        erro: "Nenhum funcionário está pronto para importar.",
      }));
      return;
    }

    setImportacaoAdiantamento((prev) => ({
      ...prev,
      etapa: "importando",
      erro: "",
    }));

    try {
      const atualizacoes = itensValidos.map((item) => {
        const currentLine = linhas.find(
          (linha) => Number(linha.funcionarioId) === Number(item.funcionarioId)
        );

        if (!currentLine) {
          throw new Error(`Funcionário ${item.funcionarioNome || item.nomePdf} não encontrado na folha.`);
        }

        const updatedLine = {
          ...currentLine,
          adiant: Number(item.valorLiquido || 0),
        } as LinhaComQuadrante;

        const funcaoMetaAtualizacao =
          updatedLine.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7)
            ? "vendedor"
            : updatedLine.funcao;

        const ignorarPercentualManual =
          updatedLine.funcao === "vendedor" ||
          updatedLine.funcao === "mecanico" ||
          (updatedLine.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7));

        // CORRECAO_SALVAMENTO_MANUAL_FOLHA_V2
const metaAtualizacao = findMetaForFuncionario({
          funcionarioNome: updatedLine.nome,
          funcao: funcaoMetaAtualizacao,
          cidade: selectedLoja,
          tipoMeta: updatedLine.tipoMeta,
        });

        const metaAtualizacaoCompetencia =
          aplicarMetaMecanicoGravataiSetembro2026({
            meta: metaAtualizacao,
            funcao: funcaoMetaAtualizacao,
            lojaId,
            ano,
            mes,
          });

        const recalculado = computeFolhaLinha({
          meta: metaAtualizacaoCompetencia,
          funcao: funcaoMetaAtualizacao,
          cidade: selectedLoja,
          funcionarioNome: updatedLine.nome,
          tipoMeta: updatedLine.tipoMeta,
          sem1: Number(updatedLine.sem1 || 0),
          sem2: Number(updatedLine.sem2 || 0),
          sem3: Number(updatedLine.sem3 || 0),
          sem4: Number(updatedLine.sem4 || 0),
          percManual1: ignorarPercentualManual ? null : updatedLine.percManual1,
          percManual2: ignorarPercentualManual ? null : updatedLine.percManual2,
          percManual3: ignorarPercentualManual ? null : updatedLine.percManual3,
          percManual4: ignorarPercentualManual ? null : updatedLine.percManual4,
          premiacoesManuais: updatedLine.premiacoesManuais || [],
          vales: updatedLine.vales || [],
          aluguel: Number(updatedLine.aluguel || 0),
          inss: Number(updatedLine.inss || 0),
          adiant: Number(item.valorLiquido || 0),
          holerite: Number(updatedLine.holerite || 0),
        });

        const boleto = calcularBoletoAjustado({
          quadrante: updatedLine.quadrante,
          funcao: updatedLine.funcao,
          lojaId,
          funcionarioNome: updatedLine.nome,
          salario: Number(updatedLine.sem1 || 0),
          totalComissao: Number(recalculado.totalComissao || 0),
          premiacao: Number(recalculado.premiacao || 0),
          vale: Number(recalculado.vale || updatedLine.vale || 0),
          aluguel: Number(updatedLine.aluguel || 0),
          inss: Number(updatedLine.inss || 0),
          adiant: Number(item.valorLiquido || 0),
          holerite: Number(updatedLine.holerite || 0),
          descontoFolhaProporcional:
            updatedLine.descontoFolhaProporcional ?? null,
          boletoOriginal: Number(recalculado.boleto || 0),
        });

        return {
          mergedLine: {
            ...updatedLine,
            ...recalculado,
            adiant: Number(item.valorLiquido || 0),
            boleto,
          } as LinhaComQuadrante,
          payload: {
            funcionarioId: Number(item.funcionarioId),
            lojaId,
            ano,
            mes,
            tipo: "adiantamento" as const,
            valor: Number(item.valorLiquido || 0),
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          },
        };
      });

      // Atualiza a tela imediatamente; o banco é salvo em paralelo.
      setFolhas((prev) => {
        let next = [...prev];

        for (const atualizacao of atualizacoes) {
          const linha = atualizacao.mergedLine;
          const index = next.findIndex(
            (f) =>
              Number(f.funcionarioId) === Number(linha.funcionarioId) &&
              Number(f.loja_id) === Number(lojaId) &&
              Number(f.ano) === Number(ano) &&
              Number(f.mes) === Number(mes)
          );

          if (index >= 0) next[index] = linha;
          else next.push(linha);
        }

        return next;
      });

      await Promise.all(
        atualizacoes.map((atualizacao) =>
          importDescontoMutation.mutateAsync(atualizacao.payload)
        )
      );

      void folhaExtrasQuery.refetch();
      void folhaBaseQuery.refetch();

      setImportacaoAdiantamento((prev) => ({
        ...prev,
        etapa: "sucesso",
        mensagem: `${itensValidos.length} adiantamento(s) importado(s) pelo Valor Líquido do PDF.`,
      }));
    } catch (err: any) {
      console.error("Erro ao importar adiantamentos:", err);
      setImportacaoAdiantamento((prev) => ({
        ...prev,
        etapa: "conferencia",
        erro: err?.message || "Erro ao salvar os adiantamentos.",
      }));
    }
  }


  function openImportacaoHolerite() {
    if (!garantirCompetenciaAberta()) return;
    setImportacaoHolerite(criarImportacaoHoleriteInicial());
  }

  function fecharImportacaoHolerite() {
    setImportacaoHolerite((prev) => ({ ...prev, open: false }));
  }

  async function processarPdfHolerite(file: File | null) {
    if (!file) return;

    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setImportacaoHolerite((prev) => ({
        ...prev,
        erro: "Selecione um arquivo PDF.",
      }));
      return;
    }

    setImportacaoHolerite((prev) => ({
      ...prev,
      etapa: "lendo",
      arquivoNome: file.name,
      erro: "",
      mensagem: "",
    }));

    try {
      const extraido = await lerPdfHoleriteMensal(file);

      if (extraido.itens.length === 0) {
        throw new Error(
          "Não encontrei funcionários com Valor Líquido no PDF da Folha Mensal."
        );
      }

      const aliases = lerAliasesImportacao();
      const candidatos = linhas
        .filter(
          (linha) =>
            linha.quadrante !== "supervisor_pj" &&
            linha.quadrante !== "supervisora_consultores_pj"
        )
        .map((linha) => ({
          id: Number(linha.funcionarioId),
          nome: linha.nome,
        }));

      const itens: ItemHoleritePdf[] = extraido.itens.map((item, index) => {
        const chaveAlias = `${lojaId}:${normalizarTextoImportacao(item.nomePdf)}`;
        const aliasId = aliases[chaveAlias];

        const porAlias = aliasId
          ? candidatos.find((funcionario) => Number(funcionario.id) === Number(aliasId))
          : null;

        const nomeCanonico = normalizarNomeImportacao(item.nomePdf);
        const exato = candidatos.find(
          (funcionario) => normalizarNomeImportacao(funcionario.nome) === nomeCanonico
        );

        const escolhido = porAlias || exato;

        if (escolhido) {
          return {
            id: `holerite-${index}-${normalizarTextoImportacao(item.nomePdf)}`,
            pagina: item.pagina,
            nomePdf: item.nomePdf,
            inss: item.inss,
            valorLiquido: item.valorLiquido,
            emprestimos: item.emprestimos,
            funcionarioId: Number(escolhido.id),
            funcionarioNome: escolhido.nome,
            status: "ok" as const,
            candidatoId: null,
            candidatoNome: null,
            scoreCandidato: 1,
          };
        }

        const candidatosOrdenados = candidatos
          .map((funcionario) => ({
            funcionario,
            score: scoreNomesImportacao(item.nomePdf, funcionario.nome),
          }))
          .sort((a, b) => b.score - a.score);

        const melhor = candidatosOrdenados[0];
        const ehPossivel = !!melhor && melhor.score >= 0.55;

        return {
          id: `holerite-${index}-${normalizarTextoImportacao(item.nomePdf)}`,
          pagina: item.pagina,
          nomePdf: item.nomePdf,
          inss: item.inss,
          valorLiquido: item.valorLiquido,
          emprestimos: item.emprestimos,
          funcionarioId: null,
          funcionarioNome: null,
          status: ehPossivel ? "possivel" : "nao_cadastrado",
          candidatoId: ehPossivel ? Number(melhor.funcionario.id) : null,
          candidatoNome: ehPossivel ? melhor.funcionario.nome : null,
          scoreCandidato: ehPossivel ? melhor.score : 0,
        };
      });

      setImportacaoHolerite((prev) => ({
        ...prev,
        etapa: "conferencia",
        competencia: extraido.competencia,
        competenciaMes: extraido.competenciaMes,
        competenciaAno: extraido.competenciaAno,
        cidadeRelatorio: extraido.cidadeRelatorio,
        itens,
        erro: "",
      }));
    } catch (err: any) {
      console.error("Erro ao ler PDF da Folha Mensal:", err);
      setImportacaoHolerite((prev) => ({
        ...prev,
        etapa: "arquivo",
        erro: err?.message || "Não foi possível ler o PDF da Folha Mensal.",
      }));
    }
  }

  function vincularItemHolerite(itemId: string, funcionarioId: number) {
    const funcionario = linhas.find(
      (linha) => Number(linha.funcionarioId) === Number(funcionarioId)
    );
    if (
      !funcionario ||
      funcionario.quadrante === "supervisor_pj" ||
      funcionario.quadrante === "supervisora_consultores_pj"
    )
      return;

    setImportacaoHolerite((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId
          ? {
              ...item,
              status: "ok",
              funcionarioId: Number(funcionario.funcionarioId),
              funcionarioNome: funcionario.nome,
              candidatoId: null,
              candidatoNome: null,
              scoreCandidato: 1,
            }
          : item
      ),
    }));

    const item = importacaoHolerite.itens.find((row) => row.id === itemId);
    if (item) {
      salvarAliasImportacao(lojaId, item.nomePdf, Number(funcionario.funcionarioId));
    }
  }

  function ignorarItemHolerite(itemId: string) {
    setImportacaoHolerite((prev) => ({
      ...prev,
      itens: prev.itens.map((item) =>
        item.id === itemId ? { ...item, status: "ignorado" } : item
      ),
    }));
  }

  function salvarImportacaoHoleritePendente() {
    if (typeof window === "undefined") return;

    window.sessionStorage.setItem(
      IMPORT_HOLERITE_PENDENTE_STORAGE_KEY,
      JSON.stringify({
        selectedLoja,
        ano,
        mes,
        importacao: importacaoHolerite,
      })
    );
  }

  function irParaCadastrarFuncionarioHolerite(item: ItemHoleritePdf) {
    if (typeof window !== "undefined") {
      salvarImportacaoHoleritePendente();

      // Guarda exatamente qual linha do PDF originou o cadastro. Assim, ao salvar
      // o funcionário no RH, a Folha consegue voltar para esta mesma conferência
      // e vincular o cadastro recém-criado pelo ID, sem depender apenas do nome.
      window.sessionStorage.setItem(
        CADASTRO_RETORNO_FOLHA_STORAGE_KEY,
        JSON.stringify({
          origem: "importacao-holerite",
          itemId: item.id,
          nomePdf: item.nomePdf,
          lojaId,
          ano,
          mes,
        })
      );

      window.sessionStorage.setItem(
        "folha-cadastro-sugerido",
        JSON.stringify({
          nome: item.nomePdf,
          lojaId,
        })
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  function irParaCadastroExistenteHolerite(funcionario: LinhaComQuadrante) {
    if (typeof window !== "undefined") {
      salvarImportacaoHoleritePendente();
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-id",
        String(funcionario.funcionarioId)
      );
      window.sessionStorage.setItem(
        "folha-funcionario-abrir-loja-id",
        String(lojaId)
      );
    }

    irParaFuncionariosDaFolha(setLocation);
  }

  async function confirmarImportacaoHolerite() {
    if (!garantirCompetenciaAberta()) return;

    const itensValidos = importacaoHolerite.itens.filter(
      (item) => item.status === "ok" && item.funcionarioId
    );

    if (itensValidos.length === 0) {
      setImportacaoHolerite((prev) => ({
        ...prev,
        erro: "Nenhum funcionário está pronto para importar.",
      }));
      return;
    }

    setImportacaoHolerite((prev) => ({
      ...prev,
      etapa: "importando",
      erro: "",
    }));

    try {
      for (const item of itensValidos) {
        const funcionarioId = Number(item.funcionarioId);
        const currentLine = linhas.find(
          (linha) => Number(linha.funcionarioId) === funcionarioId
        );

        if (!currentLine) {
          throw new Error(
            `Funcionário ${item.funcionarioNome || item.nomePdf} não encontrado na folha.`
          );
        }

        // IMPORTANTE:
        // A Folha Mensal atualiza somente INSS, HOLERITE e Empréstimos CLT.
        // O ADIANTAMENTO permanece exatamente como veio do PDF do dia 20.
        await Promise.all([
          importDescontoMutation.mutateAsync({
            funcionarioId,
            lojaId,
            ano,
            mes,
            tipo: "inss" as const,
            valor: Number(item.inss || 0),
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          }),
          importDescontoMutation.mutateAsync({
            funcionarioId,
            lojaId,
            ano,
            mes,
            tipo: "holerite" as const,
            valor: Number(item.valorLiquido || 0),
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          }),
        ]);

        const prefixoGrupo = `emprestimo-clt-pdf-${lojaId}-${funcionarioId}-${ano}-${mes}-`;

        // Remove/cancela somente empréstimos que foram criados por importação de PDF
        // nesta competência. Vales manuais são preservados.
        const gruposImportadosExistentes = Array.from(
          new Set(
            (currentLine.vales || [])
              .map((vale: any) => String(vale?.grupoId || ""))
              .filter((grupoId: string) => grupoId.startsWith(prefixoGrupo))
          )
        );

        for (const grupoId of gruposImportadosExistentes) {
          await removeValesMutation.mutateAsync({
            funcionarioId,
            lojaId,
            grupoId,
            ano,
            mes,
          });
        }

        const deveLancarEmprestimoClt = deveImportarEmprestimoClt(currentLine);

        if (deveLancarEmprestimoClt && item.emprestimos.length > 0) {
          await addValesMutation.mutateAsync({
            funcionarioId,
            lojaId,
            items: item.emprestimos.map((emprestimo) => ({
              grupoId: grupoIdEmprestimoCltPdf({
                lojaId,
                funcionarioId,
                ano,
                mes,
                contrato: emprestimo.contrato,
              }),
              descricao: `Empréstimo CLT • ${emprestimo.contrato}`,
              valorTotal: Number(emprestimo.valor || 0),
              valorParcela: Number(emprestimo.valor || 0),
              parcelas: 1,
              parcelaAtual: 1,
              ano,
              mes,
              mesOrigem: mes,
              tipo: "simples" as const,
            })),
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          });
        }
      }

      // Atualiza INSS e Holerite na tela imediatamente.
      setFolhas((prev) => {
        let next = [...prev];

        for (const item of itensValidos) {
          const funcionarioId = Number(item.funcionarioId);
          const currentLine = linhas.find(
            (linha) => Number(linha.funcionarioId) === funcionarioId
          );
          if (!currentLine) continue;

          const updatedLine = {
            ...currentLine,
            inss: Number(item.inss || 0),
            holerite: Number(item.valorLiquido || 0),
            // adiant NÃO é alterado.
          } as LinhaComQuadrante;

          const index = next.findIndex(
            (f) =>
              Number(f.funcionarioId) === funcionarioId &&
              Number(f.loja_id) === Number(lojaId) &&
              Number(f.ano) === Number(ano) &&
              Number(f.mes) === Number(mes)
          );

          if (index >= 0) next[index] = updatedLine;
          else next.push(updatedLine);
        }

        return next;
      });

      await folhaExtrasQuery.refetch();
      void folhaBaseQuery.refetch();
      void resumoSupervisorQuery.refetch();

      const totalEmprestimosDetectados = itensValidos.reduce(
        (acc, item) => acc + item.emprestimos.length,
        0
      );
      const totalEmprestimos = itensValidos.reduce((acc, item) => {
        const linha = linhas.find(
          (l) => Number(l.funcionarioId) === Number(item.funcionarioId)
        );
        return acc + (linha && deveImportarEmprestimoClt(linha) ? item.emprestimos.length : 0);
      }, 0);
      const totalEmprestimosIgnorados = Math.max(
        0,
        totalEmprestimosDetectados - totalEmprestimos
      );

      setImportacaoHolerite((prev) => ({
        ...prev,
        etapa: "sucesso",
        mensagem:
          `${itensValidos.length} holerite(s) importado(s). ` +
          `INSS e Valor Líquido atualizados; ${totalEmprestimos} empréstimo(s) CLT lançado(s) no Vale. ` +
          (totalEmprestimosIgnorados > 0
            ? `${totalEmprestimosIgnorados} empréstimo(s) CLT ignorado(s) pela função do funcionário. `
            : "") +
          `Adiantamento preservado.`,
      }));
    } catch (err: any) {
      console.error("Erro ao importar Folha Mensal:", err);
      setImportacaoHolerite((prev) => ({
        ...prev,
        etapa: "conferencia",
        erro: err?.message || "Erro ao salvar a Folha Mensal.",
      }));
    }
  }

  async function limparValoresImportadosSemana() {
    if (!garantirCompetenciaAberta()) return;

    const semana = importacaoSemana.semana;
    if (semana === 5 && !sem5Ativa) return;

    const mensalFlorianopolis = lojaId === 4 && usaMetaMensal(lojaId, ano, mes);
    const rotulo = mensalFlorianopolis ? "Liquidez Venda" : `SEM${semana}`;

    const confirmou =
      typeof window === "undefined" ||
      window.confirm(
        `Limpar todos os valores de ${rotulo} desta competência? Esta ação zera liquidez, percentual, comissão e composição da semana para todos os funcionários que possuem lançamento.`
      );

    if (!confirmou) return;

    setLimpandoSemana(true);
    setImportacaoSemana((prev) => ({ ...prev, erro: "", mensagem: "" }));

    try {
      const semanaPersistida = semanaPersistenciaVisual(semana);
      const rowsPersistidos = ((folhaBaseQuery.data ?? []) as any[]).filter(
        (row) =>
          Number(row.lojaId) === Number(lojaId) &&
          Number(row.ano) === Number(ano) &&
          Number(row.mes) === Number(mes) &&
          Number(row.semana) === Number(semanaPersistida)
      );

      const porFuncionario = new Map<number, any>();
      for (const row of rowsPersistidos) {
        porFuncionario.set(Number(row.funcionarioId), row);
      }

      if (porFuncionario.size === 0) {
        setImportacaoSemana((prev) => ({
          ...prev,
          etapa: "arquivo",
          mensagem: `Não há valores lançados em ${rotulo} para limpar.`,
        }));
        return;
      }

      await Promise.all(
        Array.from(porFuncionario.values()).map((row) =>
          importFolhaBaseMutation.mutateAsync({
            funcionarioId: Number(row.funcionarioId),
            lojaId,
            ano,
            mes,
            semana: semanaPersistida,
            funcaoSemana: null,
            composicaoSemana: [],
            liquidez: 0,
            percentualComissao: 0,
            percentualManual: null,
            valorComissao: 0,
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          })
        )
      );

      await folhaBaseQuery.refetch();
      void resumoSupervisorQuery.refetch();

      setImportacaoSemana((prev) => ({
        ...prev,
        etapa: "arquivo",
        arquivoNome: "",
        periodo: "",
        cidadeRelatorio: "",
        itens: [],
        erro: "",
        mensagem: `${rotulo} foi limpa. Todos os valores dessa importação foram zerados.`,
      }));
    } catch (err: any) {
      console.error(`Erro ao limpar ${rotulo}:`, err);
      setImportacaoSemana((prev) => ({
        ...prev,
        erro: err?.message || `Não foi possível limpar ${rotulo}.`,
      }));
    } finally {
      setLimpandoSemana(false);
    }
  }

  async function limparValoresImportadosAdiantamento() {
    if (!garantirCompetenciaAberta()) return;

    const confirmou =
      typeof window === "undefined" ||
      window.confirm(
        "Limpar todos os valores da coluna Adiant. desta competência? Esta ação zera os adiantamentos de todos os funcionários da loja."
      );

    if (!confirmou) return;

    setLimpandoAdiantamento(true);
    setImportacaoAdiantamento((prev) => ({ ...prev, erro: "", mensagem: "" }));

    try {
      const descontosByFuncionario =
        ((folhaExtrasQuery.data as any)?.descontosByFuncionario ?? {}) as Record<string, any>;

      const funcionariosComValor = Object.entries(descontosByFuncionario)
        .filter(([, descontos]) => Number(descontos?.adiant || 0) !== 0)
        .map(([funcionarioId]) => Number(funcionarioId))
        .filter((funcionarioId) => Number.isFinite(funcionarioId) && funcionarioId > 0);

      if (funcionariosComValor.length === 0) {
        setImportacaoAdiantamento((prev) => ({
          ...prev,
          etapa: "arquivo",
          mensagem: "Não há valores de adiantamento para limpar nesta competência.",
        }));
        return;
      }

      await Promise.all(
        funcionariosComValor.map((funcionarioId) =>
          importDescontoMutation.mutateAsync({
            funcionarioId,
            lojaId,
            ano,
            mes,
            tipo: "adiantamento" as const,
            valor: 0,
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          })
        )
      );

      await folhaExtrasQuery.refetch();
      void folhaBaseQuery.refetch();

      setImportacaoAdiantamento((prev) => ({
        ...prev,
        etapa: "arquivo",
        arquivoNome: "",
        competencia: "",
        competenciaMes: null,
        competenciaAno: null,
        cidadeRelatorio: "",
        itens: [],
        erro: "",
        mensagem: `${funcionariosComValor.length} adiantamento(s) zerado(s).`,
      }));
    } catch (err: any) {
      console.error("Erro ao limpar adiantamentos:", err);
      setImportacaoAdiantamento((prev) => ({
        ...prev,
        erro: err?.message || "Não foi possível limpar os adiantamentos.",
      }));
    } finally {
      setLimpandoAdiantamento(false);
    }
  }

  async function limparValoresImportadosHolerite() {
    if (!garantirCompetenciaAberta()) return;

    const confirmou =
      typeof window === "undefined" ||
      window.confirm(
        "Limpar a Folha Mensal importada desta competência? Esta ação zera INSS e Holerite e remove somente os empréstimos CLT criados pela importação do PDF. O Adiantamento e os vales manuais serão preservados."
      );

    if (!confirmou) return;

    setLimpandoHolerite(true);
    setImportacaoHolerite((prev) => ({ ...prev, erro: "", mensagem: "" }));

    try {
      const extras = (folhaExtrasQuery.data ?? {}) as any;
      const descontosByFuncionario =
        (extras.descontosByFuncionario ?? {}) as Record<string, any>;
      const valesByFuncionario =
        (extras.valesByFuncionario ?? {}) as Record<string, any[]>;

      const ids = new Set<number>();

      for (const [funcionarioIdRaw, descontos] of Object.entries(descontosByFuncionario)) {
        if (Number(descontos?.inss || 0) !== 0 || Number(descontos?.holerite || 0) !== 0) {
          const funcionarioId = Number(funcionarioIdRaw);
          if (Number.isFinite(funcionarioId) && funcionarioId > 0) ids.add(funcionarioId);
        }
      }

      for (const [funcionarioIdRaw, valesFuncionario] of Object.entries(valesByFuncionario)) {
        const funcionarioId = Number(funcionarioIdRaw);
        if (!Number.isFinite(funcionarioId) || funcionarioId <= 0) continue;

        const prefixoGrupo = `emprestimo-clt-pdf-${lojaId}-${funcionarioId}-${ano}-${mes}-`;
        if (
          (valesFuncionario || []).some((vale: any) =>
            String(vale?.grupoId || "").startsWith(prefixoGrupo)
          )
        ) {
          ids.add(funcionarioId);
        }
      }

      const funcionariosAlvo = Array.from(ids);

      if (funcionariosAlvo.length === 0) {
        setImportacaoHolerite((prev) => ({
          ...prev,
          etapa: "arquivo",
          mensagem: "Não há valores da Folha Mensal importada para limpar nesta competência.",
        }));
        return;
      }

      for (const funcionarioId of funcionariosAlvo) {
        await Promise.all([
          importDescontoMutation.mutateAsync({
            funcionarioId,
            lojaId,
            ano,
            mes,
            tipo: "inss" as const,
            valor: 0,
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          }),
          importDescontoMutation.mutateAsync({
            funcionarioId,
            lojaId,
            ano,
            mes,
            tipo: "holerite" as const,
            valor: 0,
            ultimaAlteracaoPor: usuarioLogado,
            ultimaAlteracaoEm: new Date(),
          }),
        ]);

        const prefixoGrupo = `emprestimo-clt-pdf-${lojaId}-${funcionarioId}-${ano}-${mes}-`;
        const gruposImportados = Array.from(
          new Set(
            (valesByFuncionario[String(funcionarioId)] || [])
              .map((vale: any) => String(vale?.grupoId || ""))
              .filter((grupoId: string) => grupoId.startsWith(prefixoGrupo))
          )
        );

        for (const grupoId of gruposImportados) {
          await removeValesMutation.mutateAsync({
            funcionarioId,
            lojaId,
            grupoId,
            ano,
            mes,
          });
        }
      }

      await folhaExtrasQuery.refetch();
      void folhaBaseQuery.refetch();
      void resumoSupervisorQuery.refetch();

      setImportacaoHolerite((prev) => ({
        ...prev,
        etapa: "arquivo",
        arquivoNome: "",
        competencia: "",
        competenciaMes: null,
        competenciaAno: null,
        cidadeRelatorio: "",
        itens: [],
        erro: "",
        mensagem:
          `${funcionariosAlvo.length} funcionário(s) limpo(s). ` +
          "INSS e Holerite foram zerados e os empréstimos CLT criados pelo PDF foram removidos.",
      }));
    } catch (err: any) {
      console.error("Erro ao limpar Folha Mensal:", err);
      setImportacaoHolerite((prev) => ({
        ...prev,
        erro: err?.message || "Não foi possível limpar a Folha Mensal importada.",
      }));
    } finally {
      setLimpandoHolerite(false);
    }
  }

  async function updateComposicaoSemanaPercentual(
    linha: LinhaComQuadrante,
    semana: SemanaComissaoVisual,
    funcaoComponente: FuncaoSemanaComissao,
    percentualManual: number | null
  ): Promise<LinhaComQuadrante | null> {
    if (!garantirCompetenciaAberta()) return null;

    const composicaoAtual = getComposicaoSemana(linha, semana);
    if (composicaoAtual.length <= 1) return null;

    const componenteAtual = composicaoAtual.find(
      (item) => item.funcao === funcaoComponente
    );
    if (!componenteAtual) return null;

    const liquidezComponente = Number(componenteAtual.liquidez || 0);

    // Campo vazio restaura a regra automática da função naquela semana.
    let percentualFinal = percentualManual;
    if (percentualFinal === null) {
      const metaComponente = findMetaForFuncionario({
        funcionarioNome: linha.nome,
        funcao: funcaoComponente,
        cidade: selectedLoja,
        tipoMeta: linha.tipoMeta,
      });

      const calculoAutomatico = computeFolhaLinha({
        meta: metaComponente,
        funcao: funcaoComponente,
        cidade: selectedLoja,
        funcionarioNome: linha.nome,
        tipoMeta: linha.tipoMeta,
        sem1: semana === 1 || semana === 5 ? liquidezComponente : 0,
        sem2: semana === 2 ? liquidezComponente : 0,
        sem3: semana === 3 ? liquidezComponente : 0,
        sem4: semana === 4 ? liquidezComponente : 0,
        percManual1: null,
        percManual2: null,
        percManual3: null,
        percManual4: null,
        premiacoesManuais: [],
        vales: [],
        aluguel: 0,
        inss: 0,
        adiant: 0,
        holerite: 0,
      });

      percentualFinal = Number(
        semana === 1 || semana === 5
          ? calculoAutomatico.perc1
          : semana === 2
          ? calculoAutomatico.perc2
          : semana === 3
          ? calculoAutomatico.perc3
          : calculoAutomatico.perc4
      );
    }

    if (!Number.isFinite(Number(percentualFinal)) || Number(percentualFinal) < 0) {
      return null;
    }

    const percentualAplicado = Number(percentualFinal);
    const novaComissaoComponente = Number(
      (liquidezComponente * (percentualAplicado / 100)).toFixed(2)
    );

    const novaComposicao = composicaoAtual.map((item) =>
      item.funcao === funcaoComponente
        ? {
            ...item,
            percentual: percentualAplicado,
            comissao: novaComissaoComponente,
          }
        : { ...item }
    );

    const totalLiquidezSemana = Number(
      novaComposicao
        .reduce((acc, item) => acc + Number(item.liquidez || 0), 0)
        .toFixed(2)
    );
    const totalComissaoSemana = Number(
      novaComposicao
        .reduce((acc, item) => acc + Number(item.comissao || 0), 0)
        .toFixed(2)
    );

    const linhaAtualizada = {
      ...linha,
      [campoLiquidezSemanaVisual(semana)]: totalLiquidezSemana,
      [campoPercentualSemanaVisual(semana)]: 0,
      [campoComissaoSemanaVisual(semana)]: totalComissaoSemana,
      [`funcaoSemana${semana}`]: null,
      [`composicaoSemana${semana}`]: novaComposicao,
      ultimaAlteracaoPor: usuarioLogado,
      ultimaAlteracaoEm: new Date(),
    } as LinhaComQuadrante;

    linhaAtualizada.totalLiquidez =
      Number(linhaAtualizada.sem1 || 0) +
      Number(linhaAtualizada.sem2 || 0) +
      Number(linhaAtualizada.sem3 || 0) +
      Number(linhaAtualizada.sem4 || 0) +
      Number((linhaAtualizada as any).sem5Extra || 0);

    linhaAtualizada.totalComissao =
      Number(linhaAtualizada.com1 || 0) +
      Number(linhaAtualizada.com2 || 0) +
      Number(linhaAtualizada.com3 || 0) +
      Number(linhaAtualizada.com4 || 0) +
      Number((linhaAtualizada as any).com5Extra || 0);

    linhaAtualizada.boleto = calcularBoletoAjustado({
      quadrante: linhaAtualizada.quadrante,
      funcao: linhaAtualizada.funcao,
      lojaId,
      funcionarioNome: linhaAtualizada.nome,
      salario: Number(linhaAtualizada.sem1 || 0),
      totalComissao: Number(linhaAtualizada.totalComissao || 0),
      premiacao: Number(linhaAtualizada.premiacao || 0),
      vale: Number(linhaAtualizada.vale || 0),
      aluguel: Number(linhaAtualizada.aluguel || 0),
      inss: Number(linhaAtualizada.inss || 0),
      adiant: Number(linhaAtualizada.adiant || 0),
      holerite: Number(linhaAtualizada.holerite || 0),
      descontoFolhaProporcional:
        linhaAtualizada.descontoFolhaProporcional ?? null,
      boletoOriginal: Number(linhaAtualizada.boleto || 0),
    });

    setFolhas((prev) =>
      prev.map((f) =>
        Number(f.funcionarioId) === Number(linha.funcionarioId) &&
        Number(f.loja_id) === Number(lojaId) &&
        Number(f.ano) === Number(ano) &&
        Number(f.mes) === Number(mes)
          ? linhaAtualizada
          : f
      )
    );

    try {
      await upsertFolhaBaseMutation.mutateAsync({
        funcionarioId: Number(linha.funcionarioId),
        lojaId,
        ano,
        mes,
        semana: semanaPersistenciaVisual(semana),
        funcaoSemana: null,
        composicaoSemana: novaComposicao,
        liquidez: totalLiquidezSemana,
        percentualComissao: 0,
        percentualManual: null,
        valorComissao: totalComissaoSemana,
        ultimaAlteracaoPor: usuarioLogado,
        ultimaAlteracaoEm: new Date(),
      });

      void folhaBaseQuery.refetch();
      return linhaAtualizada;
    } catch (err) {
      console.error("Erro ao ajustar percentual da semana com duas funções:", err);
      void folhaBaseQuery.refetch();
      return null;
    }
  }

  async function updateLinha(
  funcionarioId: number,
  campo: keyof FolhaMensal,
  valor: any
) {
  if (!garantirCompetenciaAberta()) return;

  const currentLine = linhas.find((l) => l.funcionarioId === funcionarioId);
  if (!currentLine) return;

  const updatedLine = {
    ...currentLine,
    [campo]: valor,
  };

  const funcaoMetaAtualizacao =
  updatedLine.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7)
    ? "vendedor"
    : updatedLine.funcao;

const ignorarPercentualManual =
  updatedLine.funcao === "vendedor" ||
  updatedLine.funcao === "mecanico" ||
  (updatedLine.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7));

const metaAtualizacao = findMetaForFuncionario({
  funcionarioNome: updatedLine.nome,
  funcao: funcaoMetaAtualizacao,
  cidade: selectedLoja,
  tipoMeta: updatedLine.tipoMeta,
});

        const metaAtualizacaoCompetencia =
          aplicarMetaMecanicoGravataiSetembro2026({
            meta: metaAtualizacao,
            funcao: funcaoMetaAtualizacao,
            lojaId,
            ano,
            mes,
          });

const recalculado = computeFolhaLinha({
  meta: metaAtualizacaoCompetencia,
  funcao: funcaoMetaAtualizacao,
  cidade: selectedLoja,
  funcionarioNome: updatedLine.nome,
  tipoMeta: updatedLine.tipoMeta,

  sem1: Number(updatedLine.sem1 || 0),
  sem2: Number(updatedLine.sem2 || 0),
  sem3: Number(updatedLine.sem3 || 0),
  sem4: Number(updatedLine.sem4 || 0),

  percManual1: ignorarPercentualManual
    ? null
    : updatedLine.percManual1,

  percManual2: ignorarPercentualManual
    ? null
    : updatedLine.percManual2,

  percManual3: ignorarPercentualManual
    ? null
    : updatedLine.percManual3,

  percManual4: ignorarPercentualManual
    ? null
    : updatedLine.percManual4,

  premiacoesManuais: updatedLine.premiacoesManuais || [],
  vales: updatedLine.vales || [],
  aluguel: Number(updatedLine.aluguel || 0),
  inss: Number(updatedLine.inss || 0),
  adiant: Number(updatedLine.adiant || 0),
  holerite: Number(updatedLine.holerite || 0),
});

  const mergedLine: FolhaMensal = {
    ...updatedLine,
    ...recalculado,
  };

  if (updatedLine.funcao === "supervisor" && lojaId === 5) {
    const calculoAci = calcularSupervisoraAci({
      joinville: Number(updatedLine.sem1 || 0),
      blumenau: Number(updatedLine.sem2 || 0),
      saoJose: Number(updatedLine.sem3 || 0),
      florianopolis: Number(updatedLine.sem4 || 0),
      gravatai: Number((updatedLine as any).sem5 || 0),
      saoLeopoldo: Number((updatedLine as any).sem6 || 0),
    });

    (mergedLine as any).sem5 = Number((updatedLine as any).sem5 || 0);
    (mergedLine as any).sem6 = Number((updatedLine as any).sem6 || 0);
    mergedLine.totalLiquidez = calculoAci.totalCarros;
    mergedLine.totalComissao = calculoAci.comissao;
  }

  setFolhas((prev) => {
    const exists = prev.some(
      (f) =>
        f.funcionarioId === funcionarioId &&
        f.loja_id === lojaId &&
        f.ano === ano &&
        f.mes === mes
    );

    if (exists) {
      return prev.map((f) =>
        f.funcionarioId === funcionarioId &&
        f.loja_id === lojaId &&
        f.ano === ano &&
        f.mes === mes
          ? mergedLine
          : f
      );
    }

    return [...prev, mergedLine];
  });
const camposBase = ["sem1", "sem2", "sem3", "sem4"] as const;
const camposDesconto = ["aluguel", "inss", "adiant", "holerite"] as const;

if (String(campo) === "sem5Extra") {
  const liquidez = Number(valor || 0);
  const funcaoSem5 =
    updatedLine.funcao === "gerente" && (lojaId === 3 || lojaId === 6 || lojaId === 7)
      ? "vendedor"
      : updatedLine.funcao;
  const metaSem5 = findMetaForFuncionario({
    funcionarioNome: updatedLine.nome,
    funcao: funcaoSem5,
    cidade: selectedLoja,
    tipoMeta: updatedLine.tipoMeta,
  });
  const calcSem5 = computeFolhaLinha({
    meta: metaSem5,
    funcao: funcaoSem5,
    cidade: selectedLoja,
    funcionarioNome: updatedLine.nome,
    tipoMeta: updatedLine.tipoMeta,
    sem1: liquidez,
    sem2: 0,
    sem3: 0,
    sem4: 0,
    percManual1: null,
    percManual2: null,
    percManual3: null,
    percManual4: null,
    premiacoesManuais: [],
    vales: [],
    aluguel: 0,
    inss: 0,
    adiant: 0,
    holerite: 0,
  });
  const percentual = Number(calcSem5.perc1 || 0);
  const comissao = Number(calcSem5.com1 || 0);

  setFolhas((prev) =>
    prev.map((f) =>
      f.funcionarioId === funcionarioId &&
      f.loja_id === lojaId &&
      f.ano === ano &&
      f.mes === mes
        ? {
            ...f,
            sem5Extra: liquidez,
            perc5Extra: percentual,
            com5Extra: comissao,
          } as any
        : f
    )
  );

  await upsertFolhaBaseMutation.mutateAsync({
    funcionarioId,
    lojaId,
    ano,
    mes,
    semana: 7,
    funcaoSemana:
      funcaoSem5 === "vendedor" || funcaoSem5 === "mecanico"
        ? (funcaoSem5 as FuncaoSemanaComissao)
        : undefined,
    composicaoSemana:
      funcaoSem5 === "vendedor" || funcaoSem5 === "mecanico"
        ? [{ funcao: funcaoSem5 as FuncaoSemanaComissao, liquidez, percentual, comissao }]
        : undefined,
    liquidez,
    percentualComissao: percentual,
    valorComissao: comissao,
    ultimaAlteracaoPor: usuarioLogado,
    ultimaAlteracaoEm: new Date(),
  });
  return;
}

if (String(campo) === "sem5" || String(campo) === "sem6") {
  const semanaEspecial = String(campo) === "sem5" ? 5 : 6;

  await upsertFolhaBaseMutation.mutateAsync({
    funcionarioId,
    lojaId,
    ano,
    mes,
    semana: semanaEspecial,
    liquidez: Number(valor || 0),
    percentualComissao: 0,
    valorComissao: 0,
    ultimaAlteracaoPor: usuarioLogado,
    ultimaAlteracaoEm: new Date(),
  });

  return;
}

if (camposBase.includes(campo as (typeof camposBase)[number])) {
    const semanaAlterada =
      campo === "sem1"
        ? 1
        : campo === "sem2"
        ? 2
        : campo === "sem3"
        ? 3
        : 4;

    const liquidez =
      semanaAlterada === 1
        ? mergedLine.sem1
        : semanaAlterada === 2
        ? mergedLine.sem2
        : semanaAlterada === 3
        ? mergedLine.sem3
        : mergedLine.sem4;

    const percentual =
      semanaAlterada === 1
        ? mergedLine.perc1
        : semanaAlterada === 2
        ? mergedLine.perc2
        : semanaAlterada === 3
        ? mergedLine.perc3
        : mergedLine.perc4;

    const comissao =
      semanaAlterada === 1
        ? mergedLine.com1
        : semanaAlterada === 2
        ? mergedLine.com2
        : semanaAlterada === 3
        ? mergedLine.com3
        : mergedLine.com4;

    await upsertFolhaBaseMutation.mutateAsync({
      funcionarioId,
      lojaId,
      ano,
      mes,
      semana: semanaAlterada,
      liquidez: Number(liquidez || 0),
      percentualComissao: Number(percentual || 0),
      valorComissao: Number(comissao || 0),

      ultimaAlteracaoPor: usuarioLogado,
      ultimaAlteracaoEm: new Date(),
    });
  }

  if (camposDesconto.includes(campo as (typeof camposDesconto)[number])) {
    const tipoMap: Record<string, "aluguel" | "inss" | "adiantamento" | "holerite"> = {
      aluguel: "aluguel",
      inss: "inss",
      adiant: "adiantamento",
      holerite: "holerite",
    };

    await saveDescontoMutation.mutateAsync({
      funcionarioId,
      lojaId,
      ano,
      mes,
      tipo: tipoMap[String(campo)],
      valor: Number(valor || 0),

      ultimaAlteracaoPor: usuarioLogado,
      ultimaAlteracaoEm: new Date(),
    });

  }
}

function openTransicaoFuncaoEditor(linha: LinhaComQuadrante) {
  if (!linha.trocaFuncaoMes) return;

  setTransicaoFuncaoEditor({
    open: true,
    linha,
    quantidadeAnterior1: String(Number(linha.trocaFuncaoMes.quantidadeAnterior1 || 0)),
    quantidadeAnterior2: String(Number(linha.trocaFuncaoMes.quantidadeAnterior2 || 0)),
    valorFixoAnterior: String(Number(linha.trocaFuncaoMes.valorFixoAnterior || 0)),
    corrigindoData: false,
    novaDataMudanca: formatarDataInputFuncionario(linha.trocaFuncaoMes.dataMudanca),
  });
}

async function salvarTransicaoFuncaoEditor() {
  const linha = transicaoFuncaoEditor.linha;
  const troca = linha?.trocaFuncaoMes;
  if (!linha || !troca) return;
  if (!garantirCompetenciaAberta()) return;

  const quantidadeAnterior1 = Math.max(
    0,
    Number(transicaoFuncaoEditor.quantidadeAnterior1 || 0)
  );
  const quantidadeAnterior2 = Math.max(
    0,
    Number(transicaoFuncaoEditor.quantidadeAnterior2 || 0)
  );
  const valorFixoAnterior = Math.max(
    0,
    parseValorBR(transicaoFuncaoEditor.valorFixoAnterior)
  );

  try {
    await upsertTransicaoFuncaoMutation.mutateAsync({
      trocaFuncaoId: Number(troca.id),
      funcionarioId: Number(linha.funcionarioId),
      lojaId,
      ano,
      mes,
      quantidadeAnterior1,
      quantidadeAnterior2,
      valorFixoAnterior,
      ultimaAlteracaoPor: usuarioLogado,
      ultimaAlteracaoEm: new Date(),
    });

    await trocasFuncaoQuery.refetch();
    setTransicaoFuncaoEditor({
      open: false,
      linha: null,
      quantidadeAnterior1: "",
      quantidadeAnterior2: "",
      valorFixoAnterior: "",
      corrigindoData: false,
      novaDataMudanca: "",
    });
  } catch (error: any) {
    console.error("Erro ao salvar transição de função:", error);
    alert(error?.message || "Não foi possível salvar a transição de função.");
  }
}

async function salvarCorrecaoDataTrocaEditor() {
  const linha = transicaoFuncaoEditor.linha;
  const troca = linha?.trocaFuncaoMes;
  const novaData = transicaoFuncaoEditor.novaDataMudanca;

  if (!linha || !troca) return;
  if (!novaData) {
    alert("Informe a nova data efetiva da troca.");
    return;
  }
  if (!garantirCompetenciaAberta()) return;

  const dataAtual = formatarDataInputFuncionario(troca.dataMudanca);
  if (dataAtual === novaData) {
    setTransicaoFuncaoEditor((prev) => ({ ...prev, corrigindoData: false }));
    return;
  }

  const confirmar = window.confirm(
    `Corrigir a data efetiva da troca de função?\n\n` +
      `${linha.nome}\n` +
      `${labelFuncaoFuncionario(troca.funcaoAnterior, lojaId)} → ${labelFuncaoFuncionario(troca.funcaoNova, lojaId)}\n` +
      `De: ${formatarDataBR(dataAtual)}\n` +
      `Para: ${formatarDataBR(novaData)}\n\n` +
      `A função não será alterada novamente. Somente a data do histórico será corrigida.`
  );

  if (!confirmar) return;

  try {
    const resultado = await corrigirDataTrocaMutation.mutateAsync({
      trocaFuncaoId: Number(troca.id),
      funcionarioId: Number(linha.funcionarioId),
      lojaId,
      novaData: dataFuncionarioParaApi(novaData),
    });

    const dataCorrigida = String((resultado as any)?.dataNova || novaData).slice(0, 10);

    setTransicaoFuncaoEditor((prev) => ({
      ...prev,
      corrigindoData: false,
      novaDataMudanca: dataCorrigida,
      linha: prev.linha
        ? {
            ...prev.linha,
            trocaFuncaoMes: prev.linha.trocaFuncaoMes
              ? { ...prev.linha.trocaFuncaoMes, dataMudanca: dataCorrigida }
              : prev.linha.trocaFuncaoMes,
          }
        : null,
    }));

    await trocasFuncaoQuery.refetch();
  } catch (error: any) {
    console.error("Erro ao corrigir data da troca de função:", error);
    alert(error?.message || "Não foi possível corrigir a data da troca de função.");
  }
}

// FOLHA_PJ_1PCT_V1
// FOLHA_1PCT_IMPORT_XLSX_V1

type RegistroRelatorioUmPctV1 = {
  nomeRelatorio: string;
  secao:
    | "venda"
    | "mecanica"
    | "alinhamento";
  liquidezBase: number;
};

function normalizarTextoUmPctV1(
  value: unknown
) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarNomeUmPctV1(
  value: unknown
) {
  return normalizarTextoUmPctV1(
    value
  )
    .replace(
      /\b(DE|DA|DO|DAS|DOS|E)\b/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim();
}

function scoreNomeUmPctV1(
  nomeA: unknown,
  nomeB: unknown
) {
  const a =
    normalizarNomeUmPctV1(
      nomeA
    );

  const b =
    normalizarNomeUmPctV1(
      nomeB
    );

  if (!a || !b) {
    return 0;
  }

  if (a === b) {
    return 1;
  }

  const tokensA =
    a.split(" ").filter(Boolean);

  const tokensB =
    b.split(" ").filter(Boolean);

  if (
    !tokensA.length ||
    !tokensB.length
  ) {
    return 0;
  }

  // O primeiro nome precisa coincidir.
  if (
    tokensA[0] !==
    tokensB[0]
  ) {
    return 0;
  }

  const setA =
    new Set(tokensA);

  const setB =
    new Set(tokensB);

  let comuns = 0;

  for (
    const token of setA
  ) {
    if (setB.has(token)) {
      comuns += 1;
    }
  }

  if (comuns < 2) {
    return 0;
  }

  const menor =
    Math.min(
      setA.size,
      setB.size
    );

  const maior =
    Math.max(
      setA.size,
      setB.size
    );

  const cobertura =
    menor > 0
      ? comuns / menor
      : 0;

  const jaccard =
    maior > 0
      ? comuns / maior
      : 0;

  const contem =
    a.includes(b) ||
    b.includes(a)
      ? 0.08
      : 0;

  return Math.min(
    1,
    cobertura * 0.72 +
      jaccard * 0.28 +
      contem
  );
}

function numeroUmPctV1(
  value: unknown
) {
  if (
    typeof value === "number"
  ) {
    return Number.isFinite(value)
      ? value
      : 0;
  }

  const raw =
    String(value ?? "")
      .trim();

  if (!raw) {
    return 0;
  }

  const limpo =
    raw
      .replace(/R\$/gi, "")
      .replace(/\s/g, "");

  if (
    limpo.includes(",")
  ) {
    const valor =
      Number(
        limpo
          .replace(/\./g, "")
          .replace(",", ".")
      );

    return Number.isFinite(valor)
      ? valor
      : 0;
  }

  const valor =
    Number(limpo);

  return Number.isFinite(valor)
    ? valor
    : 0;
}

function periodoRelatorioUmPctV1(
  matriz: unknown[][]
) {
  for (
    const row of matriz
  ) {
    for (
      const cell of row
    ) {
      if (
        typeof cell !==
        "string"
      ) {
        continue;
      }

      const match =
        cell.match(
          /(\d{2})\/(\d{2})\/(\d{4})\s*-\s*(\d{2})\/(\d{2})\/(\d{4})/
        );

      if (!match) {
        continue;
      }

      return {
        inicioDia:
          Number(match[1]),
        inicioMes:
          Number(match[2]),
        inicioAno:
          Number(match[3]),
        fimDia:
          Number(match[4]),
        fimMes:
          Number(match[5]),
        fimAno:
          Number(match[6]),
        label:
          match[0],
      };
    }
  }

  return null;
}

function lojaRelatorioUmPctV1(
  matriz: unknown[][]
) {
  const texto =
    normalizarTextoUmPctV1(
      matriz
        .slice(0, 12)
        .flat()
        .map(
          (cell) =>
            String(
              cell ?? ""
            )
        )
        .join(" ")
    );

  const lojas = [
    {
      id: 1,
      termos: [
        "JOINVILLE",
      ],
    },
    {
      id: 2,
      termos: [
        "BLUMENAU",
      ],
    },
    {
      id: 3,
      termos: [
        "SAO JOSE",
      ],
    },
    {
      id: 4,
      termos: [
        "FLORIANOPOLIS",
      ],
    },
    {
      id: 5,
      termos: [
        "ACI PROMOCOES",
        "ACI PROMOCAO",
        "ACI",
      ],
    },
    {
      id: 6,
      termos: [
        "SAO LEOPOLDO",
      ],
    },
    {
      id: 7,
      termos: [
        "GRAVATAI",
      ],
    },
  ];

  for (
    const loja of lojas
  ) {
    if (
      loja.termos.some(
        (termo) =>
          texto.includes(
            termo
          )
      )
    ) {
      return loja.id;
    }
  }

  return null;
}

function registrosRelatorioUmPctV1(
  matriz: unknown[][]
) {
  const registros:
    RegistroRelatorioUmPctV1[] =
      [];

  let secao:
    | "venda"
    | "mecanica"
    | "alinhamento"
    | null = null;

  let colNome = -1;
  let colValor = -1;

  for (
    const rowRaw of matriz
  ) {
    const row =
      Array.isArray(rowRaw)
        ? rowRaw
        : [];

    const norm =
      row.map(
        normalizarTextoUmPctV1
      );

    const primeira =
      norm[0] || "";

    if (
      primeira === "VENDA"
    ) {
      secao = "venda";
      colNome = -1;
      colValor = -1;
      continue;
    }

    if (
      primeira === "MECANICA"
    ) {
      secao = "mecanica";
      colNome = -1;
      colValor = -1;
      continue;
    }

    if (
      primeira ===
      "ALINHAMENTO"
    ) {
      secao = "alinhamento";
      colNome = -1;
      colValor = -1;
      continue;
    }

    const indiceColaborador =
      norm.findIndex(
        (cell) =>
          cell ===
          "COLABORADOR"
      );

    if (
      indiceColaborador >= 0 &&
      secao
    ) {
      colNome =
        indiceColaborador;

      const colunaSemPneu =
        norm.findIndex(
          (cell) =>
            cell ===
              "LIQ S PNEUS" ||
            cell.includes(
              "LIQ S PNEUS"
            )
        );

      const colunaLiquidez =
        norm.findIndex(
          (cell) =>
            cell ===
            "LIQUIDEZ"
        );

      if (
        colunaSemPneu >= 0
      ) {
        colValor =
          colunaSemPneu;
      } else if (
        secao ===
          "alinhamento" &&
        colunaLiquidez >= 0
      ) {
        // O bloco ALINHAMENTO do relatório
        // não possui LIQ. S/ PNEUS.
        // Nesse caso LIQUIDEZ é o equivalente.
        colValor =
          colunaLiquidez;
      } else {
        colValor = -1;
      }

      continue;
    }

    if (
      !secao ||
      colNome < 0 ||
      colValor < 0
    ) {
      continue;
    }

    const nome =
      String(
        row[colNome] ?? ""
      ).trim();

    const nomeNorm =
      normalizarTextoUmPctV1(
        nome
      );

    if (
      !nomeNorm ||
      nomeNorm ===
        "TOTAIS" ||
      nomeNorm ===
        "LOJA" ||
      nomeNorm ===
        "COLABORADOR"
    ) {
      continue;
    }

    const liquidez =
      numeroUmPctV1(
        row[colValor]
      );

    if (
      !Number.isFinite(
        liquidez
      )
    ) {
      continue;
    }

    registros.push({
      nomeRelatorio:
        nome,
      secao,
      liquidezBase:
        Math.max(
          0,
          liquidez
        ),
    });
  }

  return registros;
}

function funcaoCompativelUmPctV1(
  secao:
    | "venda"
    | "mecanica"
    | "alinhamento",
  funcao: unknown
) {
  const f =
    String(
      funcao ?? ""
    );

  if (
    secao === "venda"
  ) {
    return (
      f === "vendedor" ||
      f === "gerente"
    );
  }

  if (
    secao ===
    "mecanica"
  ) {
    return (
      f === "mecanico"
    );
  }

  return (
    f === "alinhador"
  );
}

async function importarRelatorioUmPctV1(
  file: File
) {
  if (
    !garantirCompetenciaAberta()
  ) {
    return;
  }

  setUmPorcentoImportacao({
    carregando: true,
    arquivoNome:
      file.name,
    mensagem: "",
    erro: "",
  });

  try {
    const XLSX =
      await import(
        "xlsx"
      );

    const buffer =
      await file.arrayBuffer();

    const workbook =
      XLSX.read(
        buffer,
        {
          type: "array",
        }
      );

    const matrizes:
      unknown[][][] = [];

    for (
      const sheetName of
      workbook.SheetNames
    ) {
      const sheet =
        workbook.Sheets[
          sheetName
        ];

      if (!sheet) {
        continue;
      }

      const matriz =
        XLSX.utils.sheet_to_json<
          unknown[]
        >(
          sheet,
          {
            header: 1,
            raw: true,
            defval: null,
          }
        ) as unknown[][];

      matrizes.push(
        matriz
      );
    }

    if (
      !matrizes.length
    ) {
      throw new Error(
        "A planilha não possui páginas válidas."
      );
    }

    const matrizCompleta =
      matrizes.flat();

    const periodo =
      periodoRelatorioUmPctV1(
        matrizCompleta
      );

    if (!periodo) {
      throw new Error(
        "Não consegui identificar o período do relatório."
      );
    }

    if (
      periodo.inicioMes !==
        Number(mes) ||
      periodo.inicioAno !==
        Number(ano) ||
      periodo.fimMes !==
        Number(mes) ||
      periodo.fimAno !==
        Number(ano)
    ) {
      throw new Error(
        "O relatório é do período " +
          periodo.label +
          ", mas a folha selecionada é " +
          String(mes).padStart(
            2,
            "0"
          ) +
          "/" +
          ano +
          "."
      );
    }

    const lojaRelatorio =
      lojaRelatorioUmPctV1(
        matrizCompleta
      );

    if (
      lojaRelatorio &&
      lojaRelatorio !==
        Number(lojaId)
    ) {
      throw new Error(
        "Este relatório pertence a outra loja. Selecione a loja correta antes de importar."
      );
    }

    const registros =
      registrosRelatorioUmPctV1(
        matrizCompleta
      );

    if (!registros.length) {
      throw new Error(
        "Não encontrei colaboradores com LIQ. S/ PNEUS no relatório."
      );
    }

    const funcionariosFolha =
      linhasPorQuadrante
        .flatMap(
          (grupo) =>
            grupo.linhas
        )
        .filter(
          (linha) =>
            !pjFuncionarioIds.has(
              Number(
                linha.funcionarioId
              )
            )
        )
        .filter(
          (linha) =>
            [
              "gerente",
              "vendedor",
              "mecanico",
              "alinhador",
            ].includes(
              String(
                linha.funcao ||
                ""
              )
            )
        );

    const usados =
      new Set<number>();

    const correspondencias:
      Array<{
        funcionarioId: number;
        funcionarioNome:
          string;
        liquidezBase: number;
        nomeRelatorio:
          string;
      }> = [];

    const naoEncontrados:
      string[] = [];

    for (
      const registro of
      registros
    ) {
      const candidatos =
        funcionariosFolha
          .filter(
            (linha) =>
              !usados.has(
                Number(
                  linha.funcionarioId
                )
              ) &&
              funcaoCompativelUmPctV1(
                registro.secao,
                linha.funcao
              )
          )
          .map(
            (linha) => ({
              linha,
              score:
                scoreNomeUmPctV1(
                  registro.nomeRelatorio,
                  linha.nome
                ),
            })
          )
          .filter(
            (item) =>
              item.score >=
              0.82
          )
          .sort(
            (a, b) =>
              b.score -
              a.score
          );

      const melhor =
        candidatos[0];

      const segundo =
        candidatos[1];

      const confiavel =
        Boolean(
          melhor &&
          melhor.score >=
            0.82 &&
          (
            !segundo ||
            melhor.score -
              segundo.score >=
              0.07
          )
        );

      if (
        !confiavel ||
        !melhor
      ) {
        naoEncontrados.push(
          registro.nomeRelatorio
        );
        continue;
      }

      const funcionarioId =
        Number(
          melhor.linha
            .funcionarioId
        );

      usados.add(
        funcionarioId
      );

      correspondencias.push({
        funcionarioId,
        funcionarioNome:
          String(
            melhor.linha.nome ||
            ""
          ),
        liquidezBase:
          Number(
            registro.liquidezBase ||
            0
          ),
        nomeRelatorio:
          registro.nomeRelatorio,
      });
    }

    if (
      !correspondencias.length
    ) {
      throw new Error(
        "Nenhum nome do relatório pôde ser vinculado com segurança aos funcionários da folha."
      );
    }

    for (
      const item of
      correspondencias
    ) {
      await saveUmPorcentoMutation.mutateAsync({
        funcionarioId:
          item.funcionarioId,
        lojaId:
          Number(lojaId),
        ano:
          Number(ano),
        mes:
          Number(mes),
        liquidezBase:
          Number(
            item.liquidezBase
          ),
      });
    }

    await umPorcentoQuery.refetch();

    const atualDoEditor =
      correspondencias.find(
        (item) =>
          Number(
            item.funcionarioId
          ) ===
          Number(
            umPorcentoEditor.funcionarioId
          )
      );

    if (atualDoEditor) {
      setUmPorcentoEditor(
        (prev) => ({
          ...prev,
          liquidezBase:
            String(
              atualDoEditor.liquidezBase
            ),
        })
      );
    }

    const resumoNaoEncontrados =
      naoEncontrados.length
        ? " Não vinculados: " +
          naoEncontrados
            .slice(0, 6)
            .join(", ") +
          (
            naoEncontrados.length >
            6
              ? "..."
              : ""
          )
        : "";

    setUmPorcentoImportacao({
      carregando: false,
      arquivoNome:
        file.name,
      mensagem:
        correspondencias.length +
        " funcionário(s) atualizado(s) pelo relatório de " +
        periodo.label +
        "." +
        resumoNaoEncontrados,
      erro: "",
    });

    window.alert(
      "Importação do 1% concluída.\n\n" +
      correspondencias.length +
      " funcionário(s) atualizado(s).\n" +
      "Período: " +
      periodo.label +
      (
        naoEncontrados.length
          ? "\n\nNão vinculados: " +
            naoEncontrados.join(", ")
          : ""
      )
    );
  } catch (
    error: any
  ) {
    console.error(
      error
    );

    setUmPorcentoImportacao(
      (prev) => ({
        ...prev,
        carregando: false,
        mensagem: "",
        erro:
          error?.message ||
          "Erro ao importar o relatório.",
      })
    );

    window.alert(
      error?.message ||
      "Erro ao importar o relatório do 1%."
    );
  }
}

// FOLHA_1PCT_HEADER_IMPORT_V1
function openImportacaoUmPorcentoV1() {
  if (!garantirCompetenciaAberta()) {
    return;
  }

  const input =
    document.createElement("input");

  input.type = "file";
  input.accept =
    ".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel";

  input.onchange = async () => {
    const file =
      input.files?.[0];

    if (!file) {
      return;
    }

    await importarRelatorioUmPctV1(
      file
    );
  };

  input.click();
}

function openUmPorcentoEditor(
  linha: LinhaComQuadrante
) {
  if (!garantirCompetenciaAberta()) {
    return;
  }

  setUmPorcentoImportacao({
    carregando: false,
    arquivoNome: "",
    mensagem: "",
    erro: "",
  });

  const base = Number(
    umPorcentoByFuncionario[
      Number(linha.funcionarioId)
    ] || 0
  );

  setUmPorcentoEditor({
    open: true,
    funcionarioId:
      Number(linha.funcionarioId),
    funcionarioNome:
      linha.nome,
    liquidezBase:
      base > 0
        ? String(base)
        : "",
  });
}

async function saveUmPorcentoEditor() {
  if (!umPorcentoEditor.funcionarioId) {
    return;
  }

  if (!garantirCompetenciaAberta()) {
    return;
  }

  const liquidezBase =
    Math.max(
      0,
      parseValorBR(
        umPorcentoEditor.liquidezBase
      )
    );

  await saveUmPorcentoMutation.mutateAsync({
    funcionarioId:
      Number(
        umPorcentoEditor.funcionarioId
      ),
    lojaId: Number(lojaId),
    ano: Number(ano),
    mes: Number(mes),
    liquidezBase,
  });

  setUmPorcentoEditor({
    open: false,
    funcionarioId: null,
    funcionarioNome: "",
    liquidezBase: "",
  });
}

function openCellEditor(
  linha: LinhaComQuadrante,
  campo: keyof FolhaMensal,
  label: string,
  mode: "money" | "number"
) {
  if (!garantirCompetenciaAberta()) return;

  // EDITOR_LIQUIDEZ_LOJA_GERENTE_V1
  // A Liquidez Loja do gerente é persistida na semana especial 5,
  // porém visualmente fica em liquidezLojaGerente.
  // Por isso o editor precisa abrir com o valor visual correto.
  const valorInicial =
    String(campo) === "sem5" &&
    label === "Liquidez Loja"
      ? Number(
          (linha as any).liquidezLojaGerente || 0
        )
      : Number(
          linha[campo] || 0
        );

  setCellEditor({
    open: true,
    funcionarioId: linha.funcionarioId,
    campo,
    label,
    mode,
    value: String(valorInicial),
  });
}

async function saveCellEditor() {
  if (!cellEditor.funcionarioId || !cellEditor.campo) return;

  const funcionarioId = cellEditor.funcionarioId;
  const campo = cellEditor.campo;
  const valor =
    cellEditor.mode === "money"
      ? parseValorBR(cellEditor.value)
      : Number(cellEditor.value || 0);

  // Fecha imediatamente para a interface responder sem esperar a rede.
  setCellEditor({
    open: false,
    funcionarioId: null,
    campo: null,
    label: "",
    mode: "money",
    value: "",
  });

  try {
    // GERENTE_GRAVATAI_LOJA_V3
    // Liquidez Loja do gerente usa a semana interna 5.
    // A SEM5 real continua independente na semana interna 7.
    if (
      String(campo) === "sem5" &&
      cellEditor.label === "Liquidez Loja"
    ) {
      const valorLiquidezLoja =
        Number(valor || 0);

      const linhaAtual =
        linhas.find(
          (item) =>
            Number(
              item.funcionarioId
            ) ===
            Number(
              funcionarioId
            )
        ) || null;

      const percentualLoja =
        Number(lojaId) === 3
          ? valorLiquidezLoja <= 0
            ? 0
            : valorLiquidezLoja < 360000
            ? 0.5
            : valorLiquidezLoja < 400000
            ? 1
            : valorLiquidezLoja < 440000
            ? 1.5
            : valorLiquidezLoja < 480000
            ? 2
            : valorLiquidezLoja < 520000
            ? 2.5
            : 3
          : Number(lojaId) === 7
          ? valorLiquidezLoja <= 0
            ? 0
            : valorLiquidezLoja < 360000
            ? 0.5
            : valorLiquidezLoja < 440000
            ? 1
            : valorLiquidezLoja < 480000
            ? 1.5
            : 2
          : Number(
              (linhaAtual as any)
                ?.percLojaGerente || 0
            );

      const comissaoLoja =
        Number(
          (
            valorLiquidezLoja *
            (percentualLoja / 100)
          ).toFixed(2)
        );

      // Atualiza imediatamente a tela.
      setFolhas((prev) =>
        prev.map((f) =>
          Number(f.funcionarioId) ===
            Number(funcionarioId) &&
          Number(f.loja_id) ===
            Number(lojaId) &&
          Number(f.ano) ===
            Number(ano) &&
          Number(f.mes) ===
            Number(mes)
            ? ({
                ...f,
                liquidezLojaGerente:
                  valorLiquidezLoja,
                percLojaGerente:
                  percentualLoja,
                comLojaGerente:
                  comissaoLoja,
              } as any)
            : f
        )
      );

      // Persiste exatamente o mesmo resultado.
      await upsertFolhaBaseMutation.mutateAsync({
        funcionarioId:
          Number(funcionarioId),
        lojaId:
          Number(lojaId),
        ano:
          Number(ano),
        mes:
          Number(mes),
        semana: 5,
        liquidez:
          valorLiquidezLoja,
        percentualComissao:
          percentualLoja,
        percentualManual: null,
        valorComissao:
          comissaoLoja,
        ultimaAlteracaoPor:
          usuarioLogado,
        ultimaAlteracaoEm:
          new Date(),
      });

      await folhaBaseQuery.refetch();

      return;
    }

    await updateLinha(
      funcionarioId,
      campo,
      valor
    );
  } catch (err) {
    console.error(
      "Erro ao salvar campo da folha:",
      err
    );
  }
}

async function clearCellEditor() {
  if (!cellEditor.funcionarioId || !cellEditor.campo) return;

  const funcionarioId = cellEditor.funcionarioId;
  const campo = cellEditor.campo;

  // Fecha imediatamente para a interface responder sem esperar a rede.
  setCellEditor({
    open: false,
    funcionarioId: null,
    campo: null,
    label: "",
    mode: "money",
    value: "",
  });

  try {
    await updateLinha(funcionarioId, campo, 0);
  } catch (err) {
    console.error("Erro ao limpar campo da folha:", err);
  }
}

function openPremioEditor(linha: LinhaComQuadrante) {
  if (!garantirCompetenciaAberta()) return;
  setPremioEditor({
    open: true,
    funcionarioId: Number(linha.funcionarioId),
    descricao: "",
    valor: "",
  });
}

async function addPremiacaoManual() {
  if (!garantirCompetenciaAberta()) return;
  if (!premioEditor.funcionarioId) return;

  const descricao = premioEditor.descricao.trim();
  const valor = parseValorBR(premioEditor.valor);

  if (!descricao || valor <= 0) return;

  await addPremiacaoMutation.mutateAsync({
  funcionarioId: Number(premioEditor.funcionarioId),
  lojaId: Number(lojaId),
  ano: Number(ano),
  mes: Number(mes),
  descricao,
  valor: Number(valor),

  ultimaAlteracaoPor: usuarioLogado,
  ultimaAlteracaoEm: new Date(),
});

  setPremioEditor((prev) => ({
    ...prev,
    descricao: "",
    valor: "",
  }));
}

async function removePremiacaoManual(id: string) {
  if (!garantirCompetenciaAberta()) return;
  await removePremiacaoMutation.mutateAsync({ id: Number(id) });
}

function openObsEditor(linha: LinhaComQuadrante) {
  if (!garantirCompetenciaAberta()) return;
  setObsEditor({
    open: true,
    funcionarioId: linha.funcionarioId,
    novaObs: "",
  });
}

async function addObservacao() {
  if (!garantirCompetenciaAberta()) return;
  if (!obsEditor.funcionarioId || !obsEditor.novaObs.trim()) return;

  await addObservacaoMutation.mutateAsync({
    funcionarioId: obsEditor.funcionarioId,
    lojaId,
    ano,
    mes,
    texto: obsEditor.novaObs.trim(),
  });

  setObsEditor((prev) => ({ ...prev, novaObs: "" }));
}

async function removeObservacao(index: number) {
  if (!garantirCompetenciaAberta()) return;
  if (!obsEditor.funcionarioId) return;

  const linhaAtual = linhas.find((l) => l.funcionarioId === obsEditor.funcionarioId);
  const texto =
    observacoesPublicasLinha(
      linhaAtual
    )[index];
  if (!texto) return;

  await removeObservacaoMutation.mutateAsync({
    funcionarioId: obsEditor.funcionarioId,
    lojaId,
    ano,
    mes,
    texto,
  });
}

function openConferenciaVales() {
  setConferenciaVale((prev) => ({ ...prev, open: true, erro: "", aviso: "" }));
}

function linhaConferenciaPorNome(nome: string) {
  const alvo = normalizarConferencia(nome);
  if (!alvo) return null;
  const exatos = linhas.filter((l) => normalizarConferencia(l.nome) === alvo);
  if (exatos.length === 1) return exatos[0];
  const parciais = linhas.filter((l) => {
    const sistema = normalizarConferencia(l.nome);
    return alvo.length >= 5 && (sistema.includes(alvo) || alvo.includes(sistema));
  });
  return parciais.length === 1 ? parciais[0] : null;
}

function classificarValeConferencia(
  base: Omit<ConferenciaValeItem,"funcionarioId"|"funcionarioSistema"|"status"|"validacao"|"valoresSistema">,
  opcoes?: {
    valesOverride?: any[];
    statusAnterior?: ConferenciaValeStatus;
    validacaoAnterior?: ConferenciaValeValidacao;
    forcarPendente?: boolean;
    linhaForcada?: LinhaComQuadrante | null;
  }
): ConferenciaValeItem {
  const linha = opcoes?.linhaForcada ?? linhaConferenciaPorNome(base.funcionarioWhatsapp);

  const validacaoPara = (statusNovo: ConferenciaValeStatus): ConferenciaValeValidacao => {
    if (opcoes?.forcarPendente) return "pendente";
    if (opcoes?.statusAnterior === statusNovo && opcoes?.validacaoAnterior) {
      return opcoes.validacaoAnterior;
    }
    return "pendente";
  };

  if (!linha) {
    return {
      ...base,
      funcionarioId: null,
      funcionarioSistema: null,
      status: "nao_identificado",
      validacao: validacaoPara("nao_identificado"),
      valoresSistema: [],
    };
  }

  const vales = opcoes?.valesOverride ?? (Array.isArray(linha.vales) ? linha.vales : []);
  const exato = vales.find((v:any)=>{
    if(Math.abs(Number(v?.valor||0)-Number(base.valorConferencia||0))>0.01) return false;
    const ds=String(v?.dataVale||"").slice(0,10);
    const dw=String(base.dataVale||"").slice(0,10);
    return !ds || !dw || ds===dw;
  });

  if(exato) {
    return {
      ...base,
      funcionarioId:Number(linha.funcionarioId),
      funcionarioSistema:linha.nome,
      status:"encontrado",
      validacao: validacaoPara("encontrado"),
      valoresSistema:[Number((exato as any).valor||0)],
    };
  }

  const mesmaData=vales.filter((v:any)=>String(v?.dataVale||"").slice(0,10)===String(base.dataVale||"").slice(0,10));
  const valores=(mesmaData.length?mesmaData:vales).map((v:any)=>Number(v?.valor||0)).filter((v:number)=>v>0);
  const status: ConferenciaValeStatus = valores.length ? "divergente" : "nao_lancado";

  return {
    ...base,
    funcionarioId:Number(linha.funcionarioId),
    funcionarioSistema:linha.nome,
    status,
    validacao: validacaoPara(status),
    valoresSistema:valores,
  };
}

function atualizarClassificacaoItemConferencia(
  itemId: string,
  valesOverride?: any[],
  forcarPendente = false
) {
  setConferenciaVale((prev) => ({
    ...prev,
    itens: prev.itens.map((item) => {
      if (item.id !== itemId) return item;
      const linhaAtual = item.funcionarioId
        ? linhas.find((linha) => Number(linha.funcionarioId) === Number(item.funcionarioId)) || null
        : null;
      return classificarValeConferencia(item, {
        valesOverride,
        statusAnterior: item.status,
        validacaoAnterior: item.validacao,
        forcarPendente,
        linhaForcada: linhaAtual,
      });
    }),
  }));
}

function validarItemConferenciaVale(itemId: string, validacao: ConferenciaValeValidacao) {
  setConferenciaVale((prev) => ({
    ...prev,
    itens: prev.itens.map((item) =>
      item.id === itemId ? { ...item, validacao } : item
    ),
  }));
}

function validarTodosConferenciaVale() {
  setConferenciaVale((prev) => ({
    ...prev,
    itens: prev.itens.map((item) =>
      item.status === "encontrado" && item.validacao === "pendente"
        ? { ...item, validacao: "validado" as const }
        : item
    ),
  }));
}

function abrirIdentificacaoValeConferencia(item: ConferenciaValeItem) {
  setIdentificacaoValeConferencia({
    open: true,
    itemId: item.id,
    funcionarioId: item.funcionarioId ? String(item.funcionarioId) : "",
    // O campo abre vazio; a lista aparece somente quando a usuária clica na busca.
    busca: "",
  });
}

function aplicarIdentificacaoValeConferencia(abrirLancamento = false) {
  const item = conferenciaVale.itens.find(
    (atual) => atual.id === identificacaoValeConferencia.itemId
  );
  const linha = linhas.find(
    (atual) =>
      Number(atual.funcionarioId) === Number(identificacaoValeConferencia.funcionarioId)
  );

  if (!item || !linha) {
    alert("Selecione o funcionário correto.");
    return;
  }

  const reclassificado = classificarValeConferencia(item, {
    linhaForcada: linha,
    forcarPendente: true,
  });

  setConferenciaVale((prev) => ({
    ...prev,
    open: abrirLancamento && reclassificado.status === "nao_lancado" ? false : prev.open,
    itens: prev.itens.map((atual) =>
      atual.id === item.id ? reclassificado : atual
    ),
  }));

  setIdentificacaoValeConferencia({
    open: false,
    itemId: null,
    funcionarioId: "",
    busca: "",
  });

  if (abrirLancamento && reclassificado.status === "nao_lancado") {
    const valorTotal = Number(
      reclassificado.valorTotal || reclassificado.valorConferencia || 0
    );

    setValeConferenciaRetornoId(reclassificado.id);
    setValeEditor({
      open: true,
      funcionarioId: Number(linha.funcionarioId),
      descricao: reclassificado.motivo || "Vale WhatsApp",
      valor: valorTotal > 0 ? valorTotal.toFixed(2).replace(".", ",") : "",
      parcelas: String(Math.max(1, Number(reclassificado.parcelas || 1))),
      dataVale: reclassificado.dataVale || dataValePadrao(ano, mes),
      repasseFranklyn: false,
    });
  }
}

function abrirValePelaConferencia(item: ConferenciaValeItem) {
  if (!garantirCompetenciaAberta()) return;
  if (!item.funcionarioId) return;

  const linha = linhas.find((l) => Number(l.funcionarioId) === Number(item.funcionarioId));
  if (!linha) {
    alert("Não encontrei o funcionário na folha atual.");
    return;
  }

  const valorTotal = Number(item.valorTotal || item.valorConferencia || 0);

  setValeConferenciaRetornoId(item.id);
  setConferenciaVale((prev) => ({ ...prev, open: false }));
  setValeEditor({
    open: true,
    funcionarioId: Number(item.funcionarioId),
    descricao: item.motivo || "Vale WhatsApp",
    valor: valorTotal > 0 ? valorTotal.toFixed(2).replace(".", ",") : "",
    parcelas: String(Math.max(1, Number(item.parcelas || 1))),
    dataVale: item.dataVale || dataValePadrao(ano, mes),
    repasseFranklyn: false,
  });
}

function fecharValeEditor() {
  const deveVoltar = Boolean(valeConferenciaRetornoId);
  setValeEditor({
    open: false,
    funcionarioId: null,
    descricao: "",
    valor: "",
    parcelas: "1",
    dataVale: dataValePadrao(ano, mes),
    repasseFranklyn: false,
  });

  if (deveVoltar) {
    setConferenciaVale((prev) => ({ ...prev, open: true }));
    setValeConferenciaRetornoId(null);
  }
}

async function importarArquivoConferenciaVale(file: File | null) {
  if(!file) return;
  setConferenciaVale((prev)=>({...prev,arquivoNome:file.name,carregando:true,erro:"",aviso:"",itens:[]}));
  try{
    const texto=await lerConversaWhatsApp(file);
    const extraido=extrairValesWhatsApp(texto);
    const dentro=extraido.itens.filter((item)=>{
      const m=String(item.dataVale||"").match(/^(\d{4})-(\d{2})-/);
      return !!m && Number(m[1])===ano && Number(m[2])===mes;
    });
    const itens=dentro.map((item)=>classificarValeConferencia(item));
    const nomeArq=normalizarConferencia(file.name);
    const outra=LOJAS.find((l)=>l.id!==lojaId && normalizarConferencia(l.nome).length>=5 && nomeArq.includes(normalizarConferencia(l.nome)));
    setConferenciaVale((prev)=>({...prev,carregando:false,totalMensagensVale:extraido.mensagensVale,totalForaCompetencia:Math.max(0,extraido.itens.length-dentro.length),itens,
      aviso:outra?`Atenção: o arquivo parece ser de ${outra.nome}, mas a loja selecionada é ${LOJAS.find((l)=>l.id===lojaId)?.nome||lojaId}.`:"",
      erro:extraido.mensagensVale===0?"Nenhuma mensagem estruturada com cabeçalho VALE foi encontrada.":dentro.length===0?`Existem vales no arquivo, mas nenhum pertence a ${String(mes).padStart(2,"0")}/${ano}.`:""}));
  }catch(error:any){
    setConferenciaVale((prev)=>({...prev,carregando:false,erro:error instanceof Error?error.message:"Erro ao ler o arquivo."}));
  }
}

async function setStatusBoleto(
  linha: LinhaComQuadrante,
  status: StatusBoletoFolha
) {
  if (
    !garantirCompetenciaAberta()
  ) {
    return;
  }

  const statusAtual =
    getStatusBoletoLinha(
      linha
    );

  if (
    statusAtual === status
  ) {
    return;
  }

  const marcadoresAtuais =
    Array.isArray(
      linha.observacoes
    )
      ? linha.observacoes.filter(
          (obs) =>
            isMarcadorStatusBoleto(
              obs
            )
        )
      : [];

  for (
    const marcador of
    marcadoresAtuais
  ) {
    await removeObservacaoMutation.mutateAsync({
      funcionarioId:
        Number(
          linha.funcionarioId
        ),
      lojaId:
        Number(
          linha.loja_id
        ),
      ano:
        Number(ano),
      mes:
        Number(mes),
      texto:
        marcador,
    });
  }

  let novoMarcador:
    | string
    | null = null;

  if (
    status === "acertado"
  ) {
    novoMarcador =
      STATUS_BOLETO_ACERTADO;
  }

  if (
    status === "nao_pagar"
  ) {
    novoMarcador =
      STATUS_BOLETO_NAO_PAGAR;
  }

  if (novoMarcador) {
    await addObservacaoMutation.mutateAsync({
      funcionarioId:
        Number(
          linha.funcionarioId
        ),
      lojaId:
        Number(
          linha.loja_id
        ),
      ano:
        Number(ano),
      mes:
        Number(mes),
      texto:
        novoMarcador,
    });
  }

  await folhaExtrasQuery.refetch();
}

function openValeEditor(linha: LinhaComQuadrante) {
  if (!garantirCompetenciaAberta()) return;
  setValeEditor({
    open: true,
    funcionarioId: linha.funcionarioId,
    descricao: "",
    valor: "",
    parcelas: "1",
    dataVale: dataValePadrao(ano, mes),
    repasseFranklyn: false,
  });
}

async function addVale() {
  if (!garantirCompetenciaAberta()) return;
  if (!valeEditor.funcionarioId) return;

  const descricao = valeEditor.descricao.trim();
  const valorTotal = parseValorBR(valeEditor.valor);
  const parcelas = Math.max(1, Math.floor(Number(valeEditor.parcelas || 1)));
  const dataVale = valeEditor.dataVale.trim();

  if (!descricao || valorTotal <= 0) return;

  if (!dataVale) {
    alert("Informe a data do vale.");
    return;
  }

  const [anoVale, mesVale] = dataVale.split("-").map(Number);
  if (anoVale !== ano || mesVale !== mes) {
    alert(
      `A data do vale precisa pertencer à competência ${String(mes).padStart(2, "0")}/${ano}.`
    );
    return;
  }

  const parcelasCriadas = createParcelasVale({
    descricao,
    valorTotal,
    parcelas,
    ano,
    mes,
  });

  await addValesMutation.mutateAsync({
  funcionarioId: Number(valeEditor.funcionarioId),
  lojaId,

  items: parcelasCriadas.map(
    ({ ano: anoParcela, mes: mesParcela, item }: any) => ({
      grupoId: item.grupoId,
      descricao: item.descricao,
      valorTotal,
      valorParcela: item.valor,
      parcelas: item.totalParcelas,
      parcelaAtual: item.parcelaAtual,
      ano: anoParcela,
      mes: mesParcela,
      mesOrigem: item.mesOrigem,
      tipo: item.totalParcelas > 1 ? "parcelado" as const : "simples" as const,
      dataVale,
      repasseBeneficiario: valeEditor.repasseFranklyn ? ("Franklyn" as const) : null,
    })
  ),

      ultimaAlteracaoPor: usuarioLogado,
      ultimaAlteracaoEm: new Date()
});

  const retornoConferenciaId = valeConferenciaRetornoId;
  const funcionarioIdLancado = Number(valeEditor.funcionarioId);
  const extrasAtualizados = await folhaExtrasQuery.refetch();
  await repassesFranklynQuery.refetch();

  if (retornoConferenciaId) {
    const valesAtualizados =
      (extrasAtualizados.data as any)?.valesByFuncionario?.[funcionarioIdLancado] || [];

    atualizarClassificacaoItemConferencia(
      retornoConferenciaId,
      valesAtualizados,
      true
    );

    setValeEditor({
      open: false,
      funcionarioId: null,
      descricao: "",
      valor: "",
      parcelas: "1",
      dataVale: dataValePadrao(ano, mes),
      repasseFranklyn: false,
    });
    setValeConferenciaRetornoId(null);
    setConferenciaVale((prev) => ({ ...prev, open: true }));
    return;
  }

  setValeEditor((prev) => ({
    ...prev,
    descricao: "",
    valor: "",
    parcelas: "1",
    dataVale: dataValePadrao(ano, mes),
    repasseFranklyn: false,
  }));
}

async function removeVale(vale: ValeItem) {
  if (!garantirCompetenciaAberta()) return;
  if (!valeEditor.funcionarioId) return;

  await removeValesMutation.mutateAsync({
    funcionarioId: valeEditor.funcionarioId,
    lojaId,
    grupoId: (vale as any).grupoId,
    valeId: Number((vale as any).id),
    ano,
    mes,
  });

  const extrasAtualizados = await folhaExtrasQuery.refetch();
  await repassesFranklynQuery.refetch();

  if (valeConferenciaRetornoId) {
    const valesAtualizados =
      (extrasAtualizados.data as any)?.valesByFuncionario?.[Number(valeEditor.funcionarioId)] || [];
    atualizarClassificacaoItemConferencia(
      valeConferenciaRetornoId,
      valesAtualizados,
      true
    );
  }
}

async function alterarStatusRepasseFranklyn(valeId: number, pago: boolean) {
  await setRepasseFranklynPagoMutation.mutateAsync({ valeId, pago });
}

function openNegativoEditor(linha: LinhaComQuadrante) {
  if (!garantirCompetenciaAberta()) return;
  if (linha.boleto >= 0) return;
  setNegativoEditor({
    open: true,
    linha,
  });
}

async function lançarNegativoNoPróximoMês() {
  if (!garantirCompetenciaAberta()) return;
  const linha = negativoEditor.linha;
  if (!linha) return;

  const valor = Math.abs(linha.boleto);
  if (valor <= 0) return;
  if (addValesMutation.isPending) return;

  // O negativo vai para o funcionário da linha clicada (não para o do editor de vale).
  const funcionarioIdNegativo = Number(linha.funcionarioId || 0);
  if (!funcionarioIdNegativo) {
    alert("Não foi possível identificar o funcionário desta linha. Atualize a página e tente de novo.");
    return;
  }

  const currentDate = new Date(ano, mes - 1, 1);
  const nextDate = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1);
  const proximoAno = nextDate.getFullYear();
  const proximoMes = nextDate.getMonth() + 1;

  const nomeMesAtual = currentDate.toLocaleDateString("pt-BR", {
    month: "long",
  });

  const descricao = `Negativo do mês ${nomeMesAtual}/${ano}`;

  const parcelasCriadas = createParcelasVale({
    descricao,
    valorTotal: valor,
    parcelas: 1,
    ano: proximoAno,
    mes: proximoMes,
  });

  await addValesMutation.mutateAsync({
  funcionarioId: funcionarioIdNegativo,
  lojaId,

  items: parcelasCriadas.map(
    ({ ano: anoParcela, mes: mesParcela, item }: any) => ({
      grupoId: item.grupoId,
      descricao: item.descricao,
      valorTotal:valor,
      valorParcela: item.valor,
      parcelas: item.totalParcelas,
      parcelaAtual: item.parcelaAtual,
      ano: anoParcela,
      mes: mesParcela,
      mesOrigem: item.mesOrigem,
      tipo: item.totalParcelas > 1 ? "parcelado" as const : "simples" as const,
    })
  ),

  ultimaAlteracaoPor: usuarioLogado,
  ultimaAlteracaoEm: new Date(),
});

  await folhaExtrasQuery.refetch();

  setNegativoEditor({ open: false, linha: null });
}

  function exportarBoletos() {
    const rows = linhas
      .filter(
        (linha) =>
          linha.boleto > 0 &&
          linha.quadrante !== "recepcao" &&
          !boletoBloqueadoLinha(
            linha
          )
      )
      .map((linha) => {
        const funcionario = getFuncionarioById(linha.funcionarioId) as any;
        return {
          nome: linha.nome,
          cpf: funcionario?.cpf || "",
          pix: funcionario?.pix || "",
          valor: linha.boleto,
        };
      });

    exportBoletosCsv(rows);
  }

  function openRegraSemanaEditor(
  linha: LinhaComQuadrante,
  semana: 1 | 2 | 3 | 4 | 5 | 7
  ) {
    if (!garantirCompetenciaAberta()) return;
    setRegraSemanaEditor({
      open: true,
      linha,
      semana,
    });
  }

  const linhaPremioAtual = useMemo(() => {
  if (!premioEditor.funcionarioId) return null;

  return linhas.find((l) => {
    return Number(l.funcionarioId) === Number(premioEditor.funcionarioId);
  }) || null;
}, [premioEditor.funcionarioId, linhas]);

  const premioAutomaticoAtual = useMemo(() => {
    if (!linhaPremioAtual) return { detalhes: [], total: 0 };

    // Consultores de São Leopoldo e Gravataí usam a regra mensal exclusiva
    // definida nesta tela. A discriminação precisa usar o mesmo detalhamento
    // que gerou a premiação da linha, e não a Meta 2 antiga do payrollStore.
    if (
      linhaPremioAtual.funcao === "consultor_vendas" &&
      ehConsultorSulMensal(linhaPremioAtual.loja_id)
    ) {
      const detalhesConsultorSul =
        ((linhaPremioAtual as any).detalhesPremiacaoConsultorSul || []) as Array<{
          descricao: string;
          valor: number;
        }>;

      return {
        detalhes: detalhesConsultorSul,
        total: detalhesConsultorSul.reduce(
          (acc, item) => acc + Number(item.valor || 0),
          0
        ),
      };
    }

    const detalhesPremiacaoEspecial =
  ((linhaPremioAtual as any).detalhesPremiacaoEspecial || []) as Array<{
    descricao: string;
    valor: number;
  }>;

if (detalhesPremiacaoEspecial.length > 0) {
  return {
    detalhes: detalhesPremiacaoEspecial,
    total: detalhesPremiacaoEspecial.reduce(
      (acc, item) => acc + Number(item.valor || 0),
      0
    ),
  };
}

  if (linhaPremioAtual.funcao === "supervisor") {
  const resumo = resumoSupervisorQuery.data as any;

  const totalGrupo =
    Number(resumo?.joinville || 0) +
    Number(resumo?.blumenau || 0) +
    Number(resumo?.saoJose || 0) +
    Number(resumo?.florianopolis || 0);

  const detalhes = [];

  if (totalGrupo >= 1420000) {
    detalhes.push({ descricao: "Meta Grupo R$ 1.420.000,00", valor: 250 });
  }

  if (totalGrupo >= 1540000) {
    detalhes.push({ descricao: "Meta Grupo R$ 1.540.000,00", valor: 250 });
  }

  if (totalGrupo >= 1600000) {
    detalhes.push({ descricao: "Meta Grupo R$ 1.600.000,00", valor: 250 });
  }

  if (totalGrupo > SUPERVISOR_RECORDE_GRUPO) {
    detalhes.push({
      descricao: "Recorde Grupo",
      valor: (totalGrupo * 0.001) / 4,
    });
  }

  return {
    detalhes,
    total: detalhes.reduce((acc, item) => acc + Number(item.valor || 0), 0),
  };
}
   return getPremiacaoAutomaticaDetalhes({
  funcao: linhaPremioAtual.funcao,
  cidade: linhaPremioAtual.loja_id.toString(),
  tipoMeta:
    linhaPremioAtual.funcao === "consultor_vendas" &&
   linhaPremioAtual.quadrante === "consultor_vendas_mensal"
      ? "meta2"
      : linhaPremioAtual.tipoMeta,
  sem1: linhaPremioAtual.sem1,
  sem2: linhaPremioAtual.sem2,
  sem3: linhaPremioAtual.sem3,
  sem4: linhaPremioAtual.sem4,
});

  }, [linhaPremioAtual]);

  const linhaObsAtual = useMemo(() => {
    if (!obsEditor.funcionarioId) return null;
    return linhas.find((l) => l.funcionarioId === obsEditor.funcionarioId) || null;
  }, [obsEditor.funcionarioId, linhas]);

  const linhaValeAtual = useMemo(() => {
    if (!valeEditor.funcionarioId) return null;
    return linhas.find((l) => l.funcionarioId === valeEditor.funcionarioId) || null;
  }, [valeEditor.funcionarioId, linhas]);

  function formatarFaixasMeta(
  faixas: Array<{
    minimo: number;
    percentual: number;
  }>
) {
  return faixas
    .map((faixa, index) => {
      const proximaFaixa = faixas[index + 1];

      const percentual = Number(faixa.percentual || 0)
        .toFixed(2)
        .replace(".", ",");

      if (index === 0 && proximaFaixa) {
        const limite =
          Number(proximaFaixa.minimo || 0) - 0.01;

        return `Até R$ ${money(limite)} = ${percentual}%`;
      }

      if (proximaFaixa) {
        const limite =
          Number(proximaFaixa.minimo || 0) - 0.01;

        return `R$ ${money(faixa.minimo)} até R$ ${money(
          limite
        )} = ${percentual}%`;
      }

      return `R$ ${money(
        faixa.minimo
      )} ou mais = ${percentual}%`;
    })
    .join("\n");
}

function getMetaFuncaoTexto(
  linha: LinhaComQuadrante,
  semana: number
) {
  const semanaVisual: SemanaComissaoVisual = semana === 7 ? 5 : (semana as SemanaComissaoVisual);
  const funcao = String(
    getFuncaoSemanaEfetiva(linha, semanaVisual) || linha.funcao || ""
  )
    .trim()
    .toLowerCase();

  // VENDEDOR E MECÂNICO
  if (
    funcao === "vendedor" ||
    funcao === "mecanico"
  ) {
    const regra = getRegraVendedorMecanico({
      lojaId: linha.loja_id,
      funcao,
    });

    if (regra) {
      return formatarFaixasMeta(regra.faixas);
    }
  }

  // Meta individual de alinhador (vale também para Aux. Alinhador).
  if (funcao === "alinhador" || funcao === "aux_alinhador") {
    const individual = getRegraAlinhadorIndividual({
      lojaId: linha.loja_id,
      funcionarioNome: linha.nome,
    });
    if (individual) return formatarFaixasMeta(individual.faixas);
  }

  // ALINHADOR
  if (funcao === "alinhador") {
    const regra = getRegraAlinhador({
      lojaId: linha.loja_id,
      funcionarioNome: linha.nome,
    });

    if (regra) {
      return formatarFaixasMeta(regra.faixas);
    }
  }

  // GERENTE
if (funcao === "gerente") {

  // Meta exclusiva da Liquidez Loja do gerente de São José.
  if (
    Number(linha.loja_id) === 3 &&
    semana === 5
  ) {
    return [
      "Até R$ 359.999,99 = 0,50%",
      "R$ 360.000,00 até R$ 399.999,99 = 1,00%",
      "R$ 400.000,00 até R$ 439.999,99 = 1,50%",
      "R$ 440.000,00 até R$ 479.999,99 = 2,00%",
      "R$ 480.000,00 até R$ 519.999,99 = 2,50%",
      "R$ 520.000,00 ou mais = 3,00%",
    ].join("\n");
  }
  // São José e São Leopoldo:
  // SEM1 a SEM4 = comissão normal de vendedor
  // SEM5 = comissão de gerente sobre a loja
  const gerenteSaoJoseVenda =
    (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7) &&
    ((semana >= 1 && semana <= 4) || semana === 7);

  // Florianópolis:
  // SEM1 = liquidez de venda
  // SEM2 = liquidez da loja
  const gerenteFlorianopolisVenda =
    linha.loja_id === 4 &&
    semana === 1;

  if (
    gerenteSaoJoseVenda ||
    gerenteFlorianopolisVenda
  ) {
    const regraVendedor =
      getRegraVendedorMecanico({
        lojaId: linha.loja_id,
        funcao: "vendedor",
      });

    if (regraVendedor) {
      return formatarFaixasMeta(
        regraVendedor.faixas
      );
    }
  }

  const regraGerente = getRegraGerente({
    lojaId: linha.loja_id,
  });

  if (regraGerente) {
    return formatarFaixasMeta(
      regraGerente.faixas
    );
  }
}

  return linha.regraMeta || "Sem meta cadastrada";
}

  const detalheSemanaAtual = useMemo(() => {
    const linha = regraSemanaEditor.linha;
    const semana = regraSemanaEditor.semana;
    if (!linha || !semana) return null;

    const isConsultor = linha.funcao === "consultor_vendas";
    const isRecepcao = linha.funcao === "recepcionista";
    const isSupervisor = linha.funcao === "supervisor";
    const isConsultorSulMensal =
      isConsultor && ehConsultorSulMensal(linha.loja_id);

    if (isConsultorSulMensal) {
      const naoAcumulativaSul = consultorSulPremiacaoNaoAcumulativa(linha.loja_id, ano, mes);
      const calculo = calcularConsultorSulMensal(Number(linha.sem1 || 0), {
        naoAcumulativa: naoAcumulativaSul,
      });
      const metasConsultorSul = [
        {
          minimo: 0,
          maximo: 199,
          faixa: "Até 199 carros",
          valorPorCarro: 7,
          premioAdicional: 0,
          premioAcumulado: 0,
        },
        {
          minimo: 200,
          maximo: 249,
          faixa: "200 a 249 carros",
          valorPorCarro: 7,
          premioAdicional: 300,
          premioAcumulado: naoAcumulativaSul ? 0 : 300,
        },
        {
          minimo: 250,
          maximo: 299,
          faixa: "250 a 299 carros",
          valorPorCarro: 10,
          premioAdicional: 500,
          premioAcumulado: naoAcumulativaSul ? 0 : 800,
        },
        {
          minimo: 300,
          maximo: null,
          faixa: "300 carros ou mais",
          valorPorCarro: 12,
          premioAdicional: 1000,
          premioAcumulado: naoAcumulativaSul ? 0 : 1800,
        },
      ];

      return {
        linha,
        semana,
        isConsultor: true,
        isRecepcao: false,
        isSupervisor: false,
        isConsultorSulMensal: true,
        base: calculo.totalCarros,
        percentual: calculo.valorPorCarro,
        comissao: calculo.comissao,
        regraTexto: getRegraConsultorSulTexto(calculo.totalCarros),
        metaTitulo: "Meta - Consultor de Vendas Mensal",
        metaDescricao: naoAcumulativaSul
          ? "Premiação não acumulativa: vale só a maior faixa atingida."
          : "Premiações acumulativas.",
        baseLabel: "Total de carros",
        extra: "",
        metasConsultorSul,
        premiacaoConsultorSul: calculo.premiacao,
      };
    }

    if (linha.quadrante === "supervisora_consultores_pj") {
      const cidadesAci = [
        { nome: "Joinville", carros: Number(linha.sem1 || 0) },
        { nome: "Blumenau", carros: Number(linha.sem2 || 0) },
        { nome: "São José", carros: Number(linha.sem3 || 0) },
        { nome: "Florianópolis", carros: Number(linha.sem4 || 0) },
        { nome: "Gravataí", carros: Number((linha as any).sem5 || 0) },
        { nome: "São Leopoldo", carros: Number((linha as any).sem6 || 0) },
      ];
      const calculoAci = calcularSupervisoraAci({
        joinville: cidadesAci[0].carros,
        blumenau: cidadesAci[1].carros,
        saoJose: cidadesAci[2].carros,
        florianopolis: cidadesAci[3].carros,
        gravatai: cidadesAci[4].carros,
        saoLeopoldo: cidadesAci[5].carros,
      });

      return {
        linha,
        semana,
        isConsultor: true,
        isRecepcao: false,
        isSupervisor: false,
        isSupervisoraAci: true,
        base: calculoAci.totalCarros,
        percentual: calculoAci.valorPorCarro,
        comissao: calculoAci.comissao,
        regraTexto: `R$ ${money(calculoAci.valorPorCarro)} / carro`,
        metaTitulo: "Meta - Supervisora de Consultor de Vendas - PJ",
        baseLabel: "Total de carros (6 cidades)",
        extra: "",
        cidadesAci,
      };
    }

    if (isSupervisor) {
      const lojaIdSupervisor = Number(linha.loja_id);

      const regraLoja = regraSupervisor.lojas.find(
        (loja) => loja.lojaId === lojaIdSupervisor
      );

      const liquidezLoja = Number(linha.sem1 || 0);

      const calculoLoja = calcularPremiacaoSupervisorLoja({
        lojaId: lojaIdSupervisor,
        liquidezLoja,
      });

      const resumo = resumoSupervisorQuery.data as any;

      const totalGrupo =
        Number(resumo?.joinville || 0) +
        Number(resumo?.blumenau || 0) +
        Number(resumo?.saoJose || 0) +
        Number(resumo?.florianopolis || 0);

      const calculoGrupo = calcularPremiacaoSupervisorGrupo({
        liquidezTotalGrupo: totalGrupo,
      });

      return {
        linha,
        semana,
        isConsultor: false,
        isRecepcao: false,
        isSupervisor: true,

        base: liquidezLoja,
        percentual: 0,
        comissao: Number(linha.totalComissao || 0),
        regraTexto: "",

        metaTitulo: `Metas do Supervisor - ${
          regraLoja?.nomeLoja || "Loja"
        }`,
        baseLabel: "Liquidez da loja",
        extra: "",

        supervisorMetasLoja: regraLoja?.metas || [],
        supervisorMetasGrupo: regraSupervisor.metasGrupo || [],
        supervisorLiquidezLoja: liquidezLoja,
        supervisorTotalGrupo: totalGrupo,
        supervisorTotalPremioLoja: Number(calculoLoja.total || 0),
        supervisorTotalPremioGrupo: Number(calculoGrupo.totalPorLoja || 0),
        supervisorRecorde: Number(regraSupervisor.recordeGrupoAtual || 0),
        supervisorPercentualRecorde: Number(
          regraSupervisor.percentualPremioRecorde || 0
        ),
      };
    }

    if (
      linha.funcao === "gerente" &&
      (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7)
    ) {

  // resto do código continua igual...
  const base =
  semana === 5
    ? Number((linha as any).liquidezLojaGerente || 0)
    : semana === 7
    ? Number((linha as any).sem5Extra || 0)
    : semana === 1
    ? linha.sem1
    : semana === 2
    ? linha.sem2
    : semana === 3
    ? linha.sem3
    : linha.sem4;

  const percentual =
  semana === 5
    ? Number((linha as any).percLojaGerente || 0)
    : semana === 7
    ? Number((linha as any).perc5Extra || 0)
    : semana === 1
    ? linha.perc1
    : semana === 2
    ? linha.perc2
    : semana === 3
    ? linha.perc3
    : linha.perc4;

  const comissao =
  semana === 5
    ? Number((linha as any).comLojaGerente || 0)
    : semana === 7
    ? Number((linha as any).com5Extra || 0)
    : semana === 1
    ? linha.com1
    : semana === 2
    ? linha.com2
    : semana === 3
    ? linha.com3
    : linha.com4;

return {
  linha,
  semana,
  isConsultor: false,
  isRecepcao: false,
  isSupervisor: false,
  base,
  percentual,
  comissao,
  regraTexto: `${percentual.toFixed(2)}%`,
  metaTitulo:
    semana === 5
      ? linha.loja_id === 7
        ? "Meta - Gerente Loja"
        : "Meta - Gerente"
      : "Meta - Vendedor",

  metaDescricao:
    semana === 5 &&
    linha.loja_id === 7
      ? "AtÃ© R$ 359.999,99 = 0,50%\nR$ 360.000,00 atÃ© R$ 439.999,99 = 1,00%\nR$ 440.000,00 atÃ© R$ 479.999,99 = 1,50%\nR$ 480.000,00 ou mais = 2,00%"
      : getMetaFuncaoTexto(
          linha,
          semana
        ),
  baseLabel:
    semana === 5
      ? "Liquidez Loja"
      : semana === 7
      ? "Liquidez SEM5"
      : `Liquidez SEM${semana}`,
  extra: "",
};

}

    if (isRecepcao) {
      const config = getRecepcaoConfig(linha.nome, linha.loja_id.toString());

      if (semana === 1) {
        return {
          linha,
          semana,
          isConsultor: false,
          isRecepcao: true,
          isSupervisor: false,
          base: linha.sem1,
          regraTexto: `R$ ${money(config.valorVenda)}`,
          comissao: linha.sem1 * config.valorVenda,
          metaTitulo: "Regra da recepção",
          baseLabel: "Vendas fechadas",
          extra: "",
        };
      }

      return {
        linha,
        semana,
        isConsultor: false,
        isRecepcao: true,
        isSupervisor: false,
        base: linha.sem2,
        regraTexto: `R$ ${money(config.valorEntrada)}`,
        comissao: linha.sem2 * config.valorEntrada,
        metaTitulo: "Regra da recepção",
        baseLabel: "Entradas",
        extra: "",
      };
    }

    const base =
      semana === 7
        ? Number((linha as any).sem5Extra || 0)
        : semana === 1
        ? linha.sem1
        : semana === 2
        ? linha.sem2
        : semana === 3
        ? linha.sem3
        : linha.sem4;
    const percentual =
      semana === 7
        ? Number((linha as any).perc5Extra || 0)
        : semana === 1
        ? linha.perc1
        : semana === 2
        ? linha.perc2
        : semana === 3
        ? linha.perc3
        : linha.perc4;
    const comissao =
      semana === 7
        ? Number((linha as any).com5Extra || 0)
        : semana === 1
        ? linha.com1
        : semana === 2
        ? linha.com2
        : semana === 3
        ? linha.com3
        : linha.com4;

    return {
  linha,
  semana,
  isConsultor,
  isRecepcao: false,
  isSupervisor: false,
  base,
  percentual,
  comissao,

  regraTexto: isConsultor
    ? getConsultorRegraTexto({
        cidade: linha.loja_id.toString(),
        tipoMeta: linha.tipoMeta,
        carrosSemana: base,
      })
    : `${percentual.toFixed(2)}%`,

  metaTitulo: isConsultor
    ? linha.tipoMeta === "meta2"
      ? "Meta 2"
      : "Meta 1"
    : linha.funcao === "gerente"
    ? (
        ((linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7) && ((semana >= 1 && semana <= 4) || semana === 7)) ||
        (linha.loja_id === 4 && semana === 1)
      )
      ? "Meta - Vendedor"
      : "Meta - Gerente"
    : `Meta - ${
        linha.funcao === "mecanico"
          ? "Mecânico"
          : linha.funcao === "vendedor"
          ? "Vendedor"
          : linha.funcao === "alinhador"
          ? "Alinhador"
          : linha.funcao
      }`,

  metaDescricao: isConsultor
    ? linha.regraMeta || ""
    : getMetaFuncaoTexto(linha, semana),

  baseLabel: isConsultor
    ? "Quantidade lançada"
    : "Liquidez lançada",

  extra: "",
};
  }, [regraSemanaEditor, resumoSupervisorQuery.data, ano, mes]);

  const supervisorAtual = linhas.find((l) => l.funcao === "supervisor");

const totalLiquidezGeral = Number(supervisorAtual?.sem1 || 0);

const totalComissaoGeral = linhas.reduce(
  (sum, l) => sum + Number(l.totalComissao || 0) + Number(l.premiacao || 0),
  0
);

const totalBoletoGeral = linhas.reduce((sum, l) => sum + Number(l.boleto || 0), 0);

const totalINSS = linhas.reduce((sum, l) => sum + Number(l.inss || 0), 0);
const totalAdiant = linhas.reduce((sum, l) => sum + Number(l.adiant || 0), 0);
const totalHolerite = linhas.reduce((sum, l) => sum + Number(l.holerite || 0), 0);
const totalFolhaGeral =
  (folhaFiltros.inss ? totalINSS : 0) +
  (folhaFiltros.adiant ? totalAdiant : 0) +
  (folhaFiltros.holerite ? totalHolerite : 0);
  const ordemQuadrantes: QuadranteKey[] = [
  "pj", // FOLHA_QUADRANTE_PJ_V1 — sempre primeiro
  "pj_salario",
  "gerente",
  "comissao_semanal",
  "comissao_mensal",
  "alinhador",
  "recepcao",
  "consultor_vendas",
  "consultor_vendas_mensal",
  "supervisora_consultores_pj",
  "supervisor_pj",
  "salario_fixo",
];

  const linhasPorQuadrante = useMemo(() => {
  const ehPjNovoQuadrante = (
    linha: LinhaComQuadrante
  ) =>
    pjFuncionarioIds.has(
      Number(
        linha.funcionarioId
      )
    ) &&
    linha.quadrante !==
      "supervisor_pj" &&
    linha.quadrante !==
      "supervisora_consultores_pj";

  // PJ sem comissão (função de salário fixo) ganha um quadro próprio.
  const ehPjSalario = (linha: LinhaComQuadrante) =>
    ehPjNovoQuadrante(linha) && linha.quadrante === "salario_fixo";

  return ordemQuadrantes.map((key) => {
    let linhasQuadrante =
      key === "pj"
        ? linhas.filter(
            (linha) =>
              ehPjNovoQuadrante(
                linha
              ) && !ehPjSalario(linha)
          )
        : key === "pj_salario"
        ? linhas.filter(ehPjSalario)
        : linhas.filter(
            (linha) =>
              linha.quadrante ===
                key &&
              !ehPjNovoQuadrante(
                linha
              )
          );

    // PJ e salário fixo ficam
    // organizados por função e nome.
    if (
      key === "pj" ||
      key === "pj_salario" ||
      key === "salario_fixo"
    ) {
      linhasQuadrante =
        [...linhasQuadrante]
          .sort((a, b) => {
            const funcaoCompare =
              a.funcao.localeCompare(
                b.funcao
              );

            if (
              funcaoCompare !== 0
            ) {
              return funcaoCompare;
            }

            return a.nome.localeCompare(
              b.nome
            );
          });
    }

    return {
      key,
      titulo:
        getQuadranteTitulo(
          key
        ),
      descricao:
        getQuadranteDescricao(
          key
        ),
      linhas:
        linhasQuadrante,
    };
  });
}, [linhas, pjFuncionarioIds]);
  useEffect(() => {
  if (!meQuery.isLoading && !meQuery.data) {
    setLocation("/");
  }
}, [meQuery.isLoading, meQuery.data, setLocation]);

if (
  meQuery.isLoading ||
  funcionariosQuery.isLoading ||
  folhaBaseQuery.isLoading ||
  folhaExtrasQuery.isLoading ||
  fechamentoQuery.isLoading ||
  trocasFuncaoQuery.isLoading
) {

  return (
    <div className="min-h-screen bg-black text-white flex items-center justify-center">
      <p className="text-gray-400">Carregando...</p>
    </div>
  );
}

if (!meQuery.data) {
  return null;
}

if (
  funcionariosQuery.error ||
  folhaBaseQuery.error ||
  folhaExtrasQuery.error ||
  fechamentoQuery.error ||
  trocasFuncaoQuery.error
) {

  return (
    <div className="min-h-screen bg-black text-white flex items-center justify-center">
      <p className="text-red-400">
        {funcionariosQuery.error?.message ||
  folhaBaseQuery.error?.message ||
  folhaExtrasQuery.error?.message ||
  fechamentoQuery.error?.message ||
  trocasFuncaoQuery.error?.message}
      </p>
    </div>
  );
}
  return (
    <div className="relative min-h-screen overflow-x-hidden bg-fr-050505 px-3 pb-4 pt-[calc(12px+env(safe-area-inset-top))] text-white md:p-6">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_8%_0%,rgba(212,175,55,0.11),transparent_27%),radial-gradient(circle_at_92%_8%,rgba(212,175,55,0.06),transparent_24%)]" />
      <div className="relative mx-auto flex max-w-[1900px] flex-col gap-4 md:block md:space-y-6">
        <section className="relative order-[-2] overflow-hidden rounded-3xl border border-fr-d4af37/20 bg-gradient-to-br from-fr-121212 via-fr-090909 to-fr-050505 p-4 md:order-none shadow-[0_24px_80px_rgba(0,0,0,0.42)] md:p-7">
          <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-fr-d4af37/[0.08] blur-3xl" />
          <div className="relative flex flex-col gap-4 md:gap-6 xl:flex-row xl:items-center xl:justify-between">
            <div>
              <div className="mb-2 flex items-center gap-3 md:mb-3">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLocation("/")}
                  className="h-10 w-10 rounded-xl border border-fr-d4af37/15 bg-fr-d4af37/[0.045] p-0 text-fri-d4af37 hover:bg-fr-d4af37/10 hover:text-fri-f2d675"
                >
                  <ArrowLeft className="h-5 w-5" />
                </Button>
                <span className="inline-flex items-center gap-2 rounded-full border border-fr-d4af37/20 bg-fr-d4af37/[0.055] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-fri-d8c078">
                  <Sparkles className="h-3 w-3" /> Gestão financeira
                </span>
              </div>
              <h1 className="text-2xl font-black tracking-tight text-white md:text-4xl">
                Folha de <span className="text-fri-d4af37">Pagamento</span>
              </h1>
              <p className="mt-2 hidden max-w-2xl text-sm text-gray-500 md:block">
                Conferência de liquidez, comissões, descontos, boletos e fechamento por competência.
              </p>
            </div>

            <div className="flex flex-col items-stretch gap-2 md:items-start xl:items-end">
              <div className="grid grid-cols-2 items-center gap-2 md:flex md:flex-wrap xl:justify-end [&>*]:min-h-11 [&>*]:justify-center md:[&>*]:min-h-0">
                <div
                  className={`flex items-center rounded-xl border px-3 py-2 text-xs font-bold tracking-wide ${
                    mesFechado
                      ? "border-red-500/30 bg-red-950/25 text-red-300"
                      : "border-emerald-500/25 bg-emerald-950/20 text-emerald-300"
                  }`}
                >
                  {mesFechado ? "🔒 MÊS FECHADO" : "● MÊS ABERTO"}
                </div>

                {podeGerenciarFechamento && !mesFechado && (
                  <Button
                    variant="outline"
                    className="rounded-xl border-red-500/30 bg-black/20 text-red-300 hover:bg-red-950/30 hover:text-red-200"
                    disabled={fecharMesMutation.isPending}
                    onClick={fecharMesAtual}
                  >
                    {fecharMesMutation.isPending ? "Fechando..." : "Fechar mês"}
                  </Button>
                )}

                {podeGerenciarFechamento && mesFechado && (
                  <Button
                    variant="outline"
                    className="rounded-xl border-fr-d4af37/30 bg-fr-d4af37/[0.04] text-fri-f2d675 hover:bg-fr-d4af37/10 hover:text-fri-f7e5a7"
                    onClick={() => {
                      setSenhaReabertura("");
                      setErroFechamento("");
                      setReabrirMesOpen(true);
                    }}
                  >
                    Reabrir mês
                  </Button>
                )}

                <Button
                  variant="outline"
                  className="col-span-2 rounded-xl border-fr-d4af37/30 bg-fr-d4af37/[0.04] text-fri-f2d675 hover:bg-fr-d4af37/10 hover:text-fri-f7e5a7 md:col-span-1"
                  onClick={() => setRepasseFranklynOpen(true)}
                >
                  <WalletCards className="mr-2 h-4 w-4" />
                  Repasses Franklyn
                  {totalRepasseFranklynPendente > 0 && (
                    <span className="ml-2 rounded-md bg-fr-d4af37/15 px-2 py-0.5 text-xs font-black">
                      R$ {money(totalRepasseFranklynPendente)}
                    </span>
                  )}
                </Button>

                <Button
                  className="col-span-2 rounded-xl bg-gradient-to-r from-fr-c79c2c via-fr-d4af37 to-fr-e2c45f font-bold text-black shadow-[0_10px_30px_rgba(212,175,55,0.16)] transition hover:brightness-110 md:col-span-1"
                  onClick={exportarBoletos}
                >
                  <ReceiptText className="mr-2 h-4 w-4" />
                  Exportar boletos
                </Button>
              </div>

              {mesFechado && fechamentoQuery.data?.fechadoPorNome && (
                <p className="text-xs text-gray-600">
                  Fechado por {fechamentoQuery.data.fechadoPorNome}
                  {fechamentoQuery.data.fechadoEm
                    ? ` • ${new Date(fechamentoQuery.data.fechadoEm).toLocaleString("pt-BR")}`
                    : ""}
                </p>
              )}

              {erroFechamento && !reabrirMesOpen && (
                <p className="max-w-xl text-right text-xs text-red-400">{erroFechamento}</p>
              )}
            </div>
          </div>
        </section>

        <div className="grid grid-cols-2 gap-2.5 md:grid-cols-2 md:gap-4 2xl:grid-cols-4">
          <Card className="py-0 md:py-6 col-span-2 md:col-span-1 group relative overflow-hidden rounded-2xl border border-fr-d4af37/20 bg-gradient-to-br from-fr-121212 via-fr-0b0b0b to-fr-050505 shadow-[0_18px_55px_rgba(0,0,0,0.36)] transition-all duration-300 hover:-translate-y-0.5 hover:border-fr-d4af37/45 hover:shadow-[0_22px_65px_rgba(212,175,55,0.10)]">
            <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-fr-d4af37/10 blur-3xl" />
            <CardContent className="relative p-4 md:p-5">
              <div className="mb-3 flex items-start justify-between md:mb-6">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-gray-600">Total Liquidez</p>
                  <div className="mt-2 h-px w-8 bg-gradient-to-r from-fr-d4af37 to-transparent" />
                </div>
                <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.07] p-2.5">
                  <TrendingUp className="h-4 w-4 text-fri-d4af37" />
                </div>
              </div>
              <p className="text-lg font-black tracking-tight md:text-2xl text-white md:text-3xl">R$ {money(totalLiquidezGeral)}</p>
              <p className="mt-2 hidden text-xs text-gray-600 md:block">Liquidez consolidada da competência</p>
            </CardContent>
          </Card>

          <Card className="py-0 md:py-6 group relative overflow-hidden rounded-2xl border border-fr-d4af37/20 bg-gradient-to-br from-fr-121212 via-fr-0b0b0b to-fr-050505 shadow-[0_18px_55px_rgba(0,0,0,0.36)] transition-all duration-300 hover:-translate-y-0.5 hover:border-fr-d4af37/45 hover:shadow-[0_22px_65px_rgba(212,175,55,0.10)]">
            <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-fr-d4af37/10 blur-3xl" />
            <CardContent className="relative p-4 md:p-5">
              <div className="mb-3 flex items-start justify-between md:mb-6">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-gray-600">Comissão + Premiação</p>
                  <div className="mt-2 h-px w-8 bg-gradient-to-r from-fr-d4af37 to-transparent" />
                </div>
                <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.07] p-2.5">
                  <BadgeDollarSign className="h-4 w-4 text-fri-d4af37" />
                </div>
              </div>
              <p className="text-lg font-black tracking-tight md:text-2xl text-fri-f2d675 md:text-3xl">R$ {money(totalComissaoGeral)}</p>
              <p className="mt-2 hidden text-xs text-gray-600 md:block">Custo variável calculado na folha</p>
            </CardContent>
          </Card>

          <Card className="py-0 md:py-6 group relative overflow-hidden rounded-2xl border border-emerald-500/15 bg-gradient-to-br from-fr-101311 via-fr-0b0b0b to-fr-050505 shadow-[0_18px_55px_rgba(0,0,0,0.36)] transition-all duration-300 hover:-translate-y-0.5 hover:border-emerald-500/30">
            <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-emerald-500/[0.07] blur-3xl" />
            <CardContent className="relative p-4 md:p-5">
              <div className="mb-3 flex items-start justify-between md:mb-6">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-gray-600">Total Boleto</p>
                  <div className="mt-2 h-px w-8 bg-gradient-to-r from-emerald-400/70 to-transparent" />
                </div>
                <div className="rounded-xl border border-emerald-500/15 bg-emerald-500/[0.05] p-2.5">
                  <ReceiptText className="h-4 w-4 text-emerald-400" />
                </div>
              </div>
              <p className={`text-lg font-black tracking-tight md:text-2xl md:text-3xl ${totalBoletoGeral < 0 ? "text-red-400" : "text-emerald-400"}`}>
                R$ {money(totalBoletoGeral)}
              </p>
              <p className="mt-2 hidden text-xs text-gray-600 md:block">Total previsto para exportação</p>
            </CardContent>
          </Card>

          <Card className="py-0 md:py-6 col-span-2 md:col-span-1 group relative overflow-hidden rounded-2xl border border-fr-d4af37/20 bg-gradient-to-br from-fr-121212 via-fr-0b0b0b to-fr-050505 shadow-[0_18px_55px_rgba(0,0,0,0.36)] transition-all duration-300 hover:-translate-y-0.5 hover:border-fr-d4af37/45 hover:shadow-[0_22px_65px_rgba(212,175,55,0.10)]">
            <div className="pointer-events-none absolute -right-8 -top-10 h-28 w-28 rounded-full bg-fr-d4af37/10 blur-3xl" />
            <CardContent className="relative p-4 md:p-5">
              <div className="mb-4 flex items-start justify-between">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-gray-600">Total Folha</p>
                  <div className="mt-2 h-px w-8 bg-gradient-to-r from-fr-d4af37 to-transparent" />
                </div>
                <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.07] p-2.5">
                  <WalletCards className="h-4 w-4 text-fri-d4af37" />
                </div>
              </div>
              <p className="text-lg font-black tracking-tight md:text-2xl text-emerald-400 md:text-3xl">R$ {money(totalFolhaGeral)}</p>
              <div className="mt-4 grid grid-cols-3 gap-2 text-[10px] font-semibold uppercase tracking-wide">
                <button type="button" onClick={() => setFolhaFiltros((prev) => ({ ...prev, inss: !prev.inss }))} className={`rounded-lg border px-2 py-1.5 transition ${folhaFiltros.inss ? "border-fr-d4af37/25 bg-fr-d4af37/10 text-fri-f2d675" : "border-white/[0.05] bg-white/[0.02] text-gray-700"}`}>INSS</button>
                <button type="button" onClick={() => setFolhaFiltros((prev) => ({ ...prev, adiant: !prev.adiant }))} className={`rounded-lg border px-2 py-1.5 transition ${folhaFiltros.adiant ? "border-fr-d4af37/25 bg-fr-d4af37/10 text-fri-f2d675" : "border-white/[0.05] bg-white/[0.02] text-gray-700"}`}>Adiant.</button>
                <button type="button" onClick={() => setFolhaFiltros((prev) => ({ ...prev, holerite: !prev.holerite }))} className={`rounded-lg border px-2 py-1.5 transition ${folhaFiltros.holerite ? "border-fr-d4af37/25 bg-fr-d4af37/10 text-fri-f2d675" : "border-white/[0.05] bg-white/[0.02] text-gray-700"}`}>Holerite</button>
              </div>
            </CardContent>
          </Card>
        </div>

<Card className="order-[-1] py-0 md:order-none md:py-6 sticky top-[env(safe-area-inset-top)] z-30 overflow-hidden rounded-2xl backdrop-blur-xl md:static border border-fr-d4af37/20 bg-gradient-to-br from-fr-111111 via-fr-0b0b0b to-fr-070707 shadow-[0_16px_50px_rgba(0,0,0,0.28)]">
  <CardContent className="px-3 py-3 md:px-5 md:py-4">
    <div className="grid grid-cols-[1.25fr_0.8fr_1.1fr] items-center gap-2 md:grid-cols-12 md:gap-4">
      <div className="hidden md:col-span-1 md:block">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-fri-d4af37">Filtros</p>
      </div>

      <div className="min-w-0 md:col-span-2">
        <div className="flex items-center gap-3">
          <Label className="hidden whitespace-nowrap text-gray-300 md:block">Cidade</Label>
          <Select value={selectedLoja} onValueChange={setSelectedLoja}>
            <SelectTrigger className="h-11 w-full rounded-xl border-fr-d4af37/20 bg-fr-0d0d0d text-white shadow-inner shadow-black/30 md:h-10">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-fr-d4af37/20 bg-fr-0b0b0b text-white">
              {LOJAS.map((loja) => (
                <SelectItem
                  key={loja.id}
                  value={loja.id.toString()}
                  className="text-white"
                >
                  {loja.nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="min-w-0 md:col-span-2">
        <div className="flex items-center gap-3">
          <Label className="hidden whitespace-nowrap text-gray-300 md:block">Ano</Label>
          <Input
            type="number"
            value={ano}
            onChange={(e) => setAno(parseInt(e.target.value, 10) || 2026)}
            className="h-11 w-full rounded-xl border-fr-d4af37/20 bg-fr-0d0d0d text-white shadow-inner shadow-black/30 md:h-10"
          />
        </div>
      </div>

      <div className="min-w-0 md:col-span-2">
        <div className="flex items-center gap-3">
          <Label className="hidden whitespace-nowrap text-gray-300 md:block">Mês</Label>
          <Select
            value={mes.toString()}
            onValueChange={(value) => setMes(parseInt(value, 10))}
          >
            <SelectTrigger className="h-11 w-full rounded-xl border-fr-d4af37/20 bg-fr-0d0d0d text-white shadow-inner shadow-black/30 md:h-10">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-fr-d4af37/20 bg-fr-0b0b0b text-white">
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <SelectItem
                  key={m}
                  value={m.toString()}
                  className="text-white"
                >
                  {new Date(2026, m - 1).toLocaleDateString("pt-BR", {
                    month: "long",
                  })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  </CardContent>
</Card>

        {mesFechado && (
          <div className="rounded-2xl border border-red-500/25 bg-gradient-to-r from-red-950/25 via-red-950/10 to-transparent px-5 py-4 shadow-[0_16px_45px_rgba(0,0,0,0.25)]">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div>
                <p className="font-bold text-red-300">🔒 Competência bloqueada para alterações</p>
                <p className="text-sm text-gray-400 mt-1">
                  A folha continua disponível para consulta e exportação, mas nenhum valor, premiação, vale, observação ou importação pode ser alterado enquanto o mês estiver fechado.
                </p>
              </div>
              <div className="text-xs text-gray-500 md:text-right">
                <p>{String(mes).padStart(2, "0")}/{ano} • {LOJAS.find((loja) => loja.id === lojaId)?.nome}</p>
              </div>
            </div>
          </div>
        )}

        {usaMetaSemanal(lojaId, ano, mes) && (
          <div className="rounded-2xl border border-fr-d4af37/20 bg-gradient-to-r from-fr-111111 via-fr-0b0b0b to-fr-080808 px-5 py-4 shadow-[0_16px_45px_rgba(0,0,0,0.22)]">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-bold text-fri-f2d675">Semanas da competência</p>
                <p className="mt-1 text-sm text-gray-500">
                  SEM1 a SEM4 ficam disponíveis normalmente. Abra a SEM5 somente nos meses que tiverem uma quinta semana de produção.
                </p>
              </div>
              {sem5Ativa ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="inline-flex items-center justify-center rounded-xl border border-green-500/25 bg-green-500/[0.08] px-4 py-2 text-sm font-bold text-green-300">
                    ✓ SEM5 ATIVA
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={desativarSem5Competencia}
                    disabled={mesFechado || desativarSem5Mutation.isPending}
                    className="border-red-500/30 bg-red-500/[0.04] text-red-300 hover:border-red-400/50 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                  >
                    {desativarSem5Mutation.isPending ? "Removendo..." : "Remover SEM5"}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  onClick={ativarSem5Competencia}
                  disabled={mesFechado || ativarSem5Mutation.isPending}
                  className="bg-fr-d4af37 text-black hover:bg-fr-f2d675 disabled:opacity-50"
                >
                  {ativarSem5Mutation.isPending ? "Adicionando..." : "+ Adicionar SEM5"}
                </Button>
              )}
            </div>
          </div>
        )}

        {linhas.length === 0 ? (
          <Card className="rounded-2xl border-fr-d4af37/20 bg-gradient-to-br from-fr-111111 to-fr-080808 text-white shadow-[0_16px_45px_rgba(0,0,0,0.25)]">
            <CardContent className="py-10 text-center text-gray-400">
              Nenhum funcionário ativo cadastrado para esta cidade.
            </CardContent>
          </Card>
        ) : (
          linhasPorQuadrante.map((grupo) => (
            <TabelaQuadrante
              key={grupo.key}
              titulo={grupo.titulo}
              descricao={grupo.descricao}
              linhas={grupo.linhas}
              quadrante={grupo.key}
              onOpenCellEditor={openCellEditor}
              onOpenPremioEditor={openPremioEditor}
              onOpenObsEditor={openObsEditor}
              onOpenValeEditor={openValeEditor}
              onOpenConferenciaVales={openConferenciaVales}
              onOpenNegativoEditor={(linha) => setNegativoEditor({ open: true, linha })}
              onOpenRegraSemanaEditor={openRegraSemanaEditor}
              onOpenFuncionarioDetalhe={(linha) =>
                setFuncionarioDetalheId(Number(linha.funcionarioId))
              }
              onOpenTransicaoFuncao={openTransicaoFuncaoEditor}
              onOpenImportacaoSemana={openImportacaoSemana}
              onOpenImportacaoAdiantamento={openImportacaoAdiantamento}
              onOpenImportacaoHolerite={openImportacaoHolerite}
              onOpenUmPorcentoEditor={openUmPorcentoEditor}
              onOpenImportacaoUmPorcento={openImportacaoUmPorcentoV1}
              umPorcentoByFuncionario={umPorcentoByFuncionario}
              pjFuncionarioIds={pjFuncionarioIds}
              onUpdateComposicaoSemanaPercentual={updateComposicaoSemanaPercentual}
              sem5Ativa={sem5Ativa}
            />
          ))
        )}
      </div>

      <MobileTabBar itens={itensModulos} />

      <Dialog
        open={transicaoFuncaoEditor.open}
        onOpenChange={(open) => {
          if (
            !open &&
            !upsertTransicaoFuncaoMutation.isPending &&
            !corrigirDataTrocaMutation.isPending
          ) {
            setTransicaoFuncaoEditor({
              open: false,
              linha: null,
              quantidadeAnterior1: "",
              quantidadeAnterior2: "",
              valorFixoAnterior: "",
              corrigindoData: false,
              novaDataMudanca: "",
            });
          }
        }}
      >
        <DialogContent className="border border-orange-400/30 bg-fr-090909 text-white sm:max-w-2xl max-h-[90vh] overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
          {transicaoFuncaoEditor.linha?.trocaFuncaoMes && (() => {
            const linha = transicaoFuncaoEditor.linha as LinhaComQuadrante;
            const troca = linha.trocaFuncaoMes as TrocaFuncaoMes;
            const proporcao = calcularProporcaoTrocaFuncao(troca.dataMudanca, ano, mes);
            const configRecepcao = getRecepcaoConfig(linha.nome, String(lojaId));
            const quantidadeAnterior1 = Math.max(
              0,
              Number(transicaoFuncaoEditor.quantidadeAnterior1 || 0)
            );
            const quantidadeAnterior2 = Math.max(
              0,
              Number(transicaoFuncaoEditor.quantidadeAnterior2 || 0)
            );
            const comissaoAnteriorPreview =
              troca.funcaoAnterior === "recepcionista"
                ? Number(
                    (
                      quantidadeAnterior1 * Number(configRecepcao.valorVenda || 0) +
                      ([3, 4].includes(lojaId)
                        ? quantidadeAnterior2 * Number(configRecepcao.valorEntrada || 0)
                        : 0)
                    ).toFixed(2)
                  )
                : 0;

            // A comissão da Recepção não compõe a folha fixa. No exemplo do
            // Leonardo: R$ 3.168,27 - R$ 568,50 = R$ 2.599,77 de folha base
            // para a proporcionalidade da mudança.
            const totalFolha = Math.max(
              0,
              Number(linha.inss || 0) +
                Number(linha.adiant || 0) +
                Number(linha.holerite || 0) -
                Number(comissaoAnteriorPreview || 0)
            );
            const descontoNovaFuncao =
              proporcao &&
              funcaoAnteriorUsaFolhaFixa(troca.funcaoAnterior, lojaId, ano, mes) &&
              quadranteDescontaFolhaCompleta(linha.quadrante)
                ? Number((totalFolha * proporcao.proporcaoNovaFuncao).toFixed(2))
                : totalFolha;
            const parcelaFuncaoAnterior = Math.max(0, totalFolha - descontoNovaFuncao);
            const comissaoNovaFuncao = Math.max(
              0,
              Number(linha.totalComissao || 0) - Number(linha.comissaoFuncaoAnterior || 0)
            );
            const totalComissaoPreview = Number(
              (comissaoNovaFuncao + comissaoAnteriorPreview).toFixed(2)
            );

            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-fri-f2d675">Transição de função</DialogTitle>
                  <DialogDescription className="text-gray-400">
                    {linha.nome} • {labelFuncaoFuncionario(troca.funcaoAnterior, lojaId)} → {labelFuncaoFuncionario(troca.funcaoNova, lojaId)} • {formatarDataBR(troca.dataMudanca)}
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">Função anterior</p>
                      <p className="mt-1 font-semibold text-orange-300">
                        {labelFuncaoFuncionario(troca.funcaoAnterior, lojaId)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">Nova função</p>
                      <p className="mt-1 font-semibold text-fri-f2d675">
                        {labelFuncaoFuncionario(troca.funcaoNova, lojaId)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-white/10 bg-white/[0.025] p-3">
                      <p className="text-[10px] uppercase tracking-wider text-gray-500">Data efetiva</p>

                      {!transicaoFuncaoEditor.corrigindoData ? (
                        <>
                          <p className="mt-1 font-semibold text-white">
                            {formatarDataBR(troca.dataMudanca)}
                          </p>
                          {!mesFechado && (
                            <Button
                              type="button"
                              variant="ghost"
                              className="mt-2 h-8 px-2 text-xs text-fri-f2d675 hover:bg-fr-d4af37/10 hover:text-fri-f2d675"
                              disabled={
                                upsertTransicaoFuncaoMutation.isPending ||
                                corrigirDataTrocaMutation.isPending
                              }
                              onClick={() =>
                                setTransicaoFuncaoEditor((prev) => ({
                                  ...prev,
                                  corrigindoData: true,
                                  novaDataMudanca: formatarDataInputFuncionario(troca.dataMudanca),
                                }))
                              }
                            >
                              Corrigir data
                            </Button>
                          )}
                        </>
                      ) : (
                        <div className="mt-2 space-y-2">
                          <Input
                            type="date"
                            value={transicaoFuncaoEditor.novaDataMudanca}
                            onChange={(e) =>
                              setTransicaoFuncaoEditor((prev) => ({
                                ...prev,
                                novaDataMudanca: e.target.value,
                              }))
                            }
                            disabled={corrigirDataTrocaMutation.isPending}
                            className="h-9 border-fr-d4af37/30 bg-black text-sm"
                          />
                          <div className="flex gap-2">
                            <Button
                              type="button"
                              className="h-8 flex-1 bg-fr-d4af37 px-2 text-xs font-semibold text-black hover:bg-fr-f2d675"
                              disabled={corrigirDataTrocaMutation.isPending}
                              onClick={salvarCorrecaoDataTrocaEditor}
                            >
                              {corrigirDataTrocaMutation.isPending ? "Salvando..." : "Salvar data"}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              className="h-8 px-2 text-xs text-gray-400"
                              disabled={corrigirDataTrocaMutation.isPending}
                              onClick={() =>
                                setTransicaoFuncaoEditor((prev) => ({
                                  ...prev,
                                  corrigindoData: false,
                                  novaDataMudanca: formatarDataInputFuncionario(troca.dataMudanca),
                                }))
                              }
                            >
                              Cancelar
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {troca.funcaoAnterior === "recepcionista" && (
                    <div className="rounded-xl border border-orange-400/25 bg-orange-500/[0.055] p-4">
                      <p className="font-semibold text-orange-200">Produção da Recepção antes da troca</p>
                      <p className="mt-1 text-xs text-gray-400">
                        Esta produção pertence à função anterior e é somada à comissão do mês sem criar um segundo cadastro.
                      </p>
                      <div className={`mt-4 grid grid-cols-1 gap-4 ${[3, 4].includes(lojaId) ? "sm:grid-cols-2" : ""}`}>
                        <div>
                          <Label className="text-gray-300">Vendas fechadas</Label>
                          <Input
                            type="number"
                            min="0"
                            step="1"
                            disabled={mesFechado}
                            value={transicaoFuncaoEditor.quantidadeAnterior1}
                            onChange={(e) =>
                              setTransicaoFuncaoEditor((prev) => ({
                                ...prev,
                                quantidadeAnterior1: e.target.value,
                              }))
                            }
                            className="mt-1 border-orange-400/25 bg-black"
                          />
                          <p className="mt-1 text-xs text-gray-500">
                            R$ {money(configRecepcao.valorVenda)} por venda
                          </p>
                        </div>

                        {[3, 4].includes(lojaId) && (
                          <div>
                            <Label className="text-gray-300">Entradas</Label>
                            <Input
                              type="number"
                              min="0"
                              step="1"
                              disabled={mesFechado}
                              value={transicaoFuncaoEditor.quantidadeAnterior2}
                              onChange={(e) =>
                                setTransicaoFuncaoEditor((prev) => ({
                                  ...prev,
                                  quantidadeAnterior2: e.target.value,
                                }))
                              }
                              className="mt-1 border-orange-400/25 bg-black"
                            />
                            <p className="mt-1 text-xs text-gray-500">
                              R$ {money(configRecepcao.valorEntrada)} por entrada
                            </p>
                          </div>
                        )}
                      </div>
                      <div className="mt-4 flex items-center justify-between border-t border-orange-400/15 pt-3">
                        <span className="text-sm text-gray-300">Comissão da função anterior</span>
                        <strong className="text-orange-300">R$ {money(comissaoAnteriorPreview)}</strong>
                      </div>
                    </div>
                  )}

                  {funcaoAnteriorUsaFolhaFixa(troca.funcaoAnterior, lojaId, ano, mes) && (
                    <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.04] p-4">
                      <p className="font-semibold text-fri-f2d675">Proporção da folha na mudança</p>
                      <p className="mt-1 text-xs text-gray-400">
                        O Holerite oficial não é recalculado. A proporção define apenas quanto de INSS + Adiantamento + Holerite será compensado na comissão da nova função.
                      </p>

                      {proporcao && (
                        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <div className="rounded-lg bg-black/35 p-3">
                            <p className="text-[10px] uppercase text-gray-500">Função anterior</p>
                            <p className="mt-1 font-semibold text-white">{proporcao.diasFuncaoAnterior} dia(s)</p>
                          </div>
                          <div className="rounded-lg bg-black/35 p-3">
                            <p className="text-[10px] uppercase text-gray-500">Nova função</p>
                            <p className="mt-1 font-semibold text-white">{proporcao.diasFuncaoNova} dia(s)</p>
                          </div>
                          <div className="rounded-lg bg-black/35 p-3">
                            <p className="text-[10px] uppercase text-gray-500">% nova função</p>
                            <p className="mt-1 font-semibold text-fri-f2d675">{(proporcao.proporcaoNovaFuncao * 100).toFixed(2)}%</p>
                          </div>
                          <div className="rounded-lg bg-black/35 p-3">
                            <p className="text-[10px] uppercase text-gray-500">Folha total</p>
                            <p className="mt-1 font-semibold text-white">R$ {money(totalFolha)}</p>
                          </div>
                        </div>
                      )}

                      <div className="mt-4 space-y-2 border-t border-fr-d4af37/15 pt-3 text-sm">
                        <div className="flex justify-between gap-4">
                          <span className="text-gray-400">Parcela vinculada à função anterior</span>
                          <strong className="text-white">R$ {money(parcelaFuncaoAnterior)}</strong>
                        </div>
                        <div className="flex justify-between gap-4">
                          <span className="text-gray-300">Desconto aplicado na comissão da nova função</span>
                          <strong className="text-fri-f2d675">R$ {money(descontoNovaFuncao)}</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="rounded-xl border border-white/10 bg-white/[0.025] p-4">
                    <div className="flex justify-between gap-4 text-sm">
                      <span className="text-gray-400">Comissão da nova função</span>
                      <strong className="text-white">R$ {money(comissaoNovaFuncao)}</strong>
                    </div>
                    {troca.funcaoAnterior === "recepcionista" && (
                      <div className="mt-2 flex justify-between gap-4 text-sm">
                        <span className="text-gray-400">Comissão da Recepção</span>
                        <strong className="text-orange-300">R$ {money(comissaoAnteriorPreview)}</strong>
                      </div>
                    )}
                    <div className="mt-3 flex justify-between gap-4 border-t border-white/10 pt-3">
                      <span className="font-semibold text-gray-300">Total comissão do mês</span>
                      <strong className="text-fri-f2d675">R$ {money(totalComissaoPreview)}</strong>
                    </div>
                  </div>
                </div>

                <DialogFooter className="gap-2 sm:gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={
                      upsertTransicaoFuncaoMutation.isPending ||
                      corrigirDataTrocaMutation.isPending
                    }
                    onClick={() =>
                      setTransicaoFuncaoEditor({
                        open: false,
                        linha: null,
                        quantidadeAnterior1: "",
                        quantidadeAnterior2: "",
                        valorFixoAnterior: "",
                        corrigindoData: false,
                        novaDataMudanca: "",
                      })
                    }
                  >
                    Fechar
                  </Button>
                  {!mesFechado && (
                    <Button
                      type="button"
                      className="bg-fr-d4af37 text-black hover:bg-fr-f2d675"
                      disabled={
                        upsertTransicaoFuncaoMutation.isPending ||
                        corrigirDataTrocaMutation.isPending ||
                        transicaoFuncaoEditor.corrigindoData
                      }
                      onClick={salvarTransicaoFuncaoEditor}
                    >
                      {upsertTransicaoFuncaoMutation.isPending ? "Salvando..." : "Salvar transição"}
                    </Button>
                  )}
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog
        open={importacaoSemana.open}
        onOpenChange={(open) => {
          if (!open && importacaoSemana.etapa !== "importando") {
            fecharImportacaoSemana();
          }
        }}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-5xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              {lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                ? "Importar relatório — Liquidez Venda"
                : `Importar relatório — SEM${importacaoSemana.semana}`}
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              O sistema importa VENDA e MECÂNICA usando a coluna LIQ. S/ PNEUS. Em São José, Florianópolis e São Leopoldo, se o gerente estiver no bloco VENDA, a Liquidez Venda dele também é preenchida. Alinhamento continua manual.
              {lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                ? " Em Florianópolis, o valor é gravado na liquidez mensal."
                : ""}
            </DialogDescription>
          </DialogHeader>

          {importacaoSemana.etapa === "arquivo" && (
            <div className="space-y-4">
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-5">
                <Label className="text-gray-300 block mb-3">Arquivo Excel (.xlsx)</Label>
                <Input
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                  onChange={(e) => processarArquivoImportacao(e.target.files?.[0] || null)}
                />
                <p className="text-xs text-gray-500 mt-3">
                  {lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                    ? "Se a liquidez mensal já tiver valores, a confirmação substituirá somente os funcionários encontrados no relatório."
                    : "Se a semana já tiver valores, a confirmação substituirá somente os funcionários encontrados no relatório."}
                </p>

                <div className="mt-4 flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={limpandoSemana || mesFechado}
                    onClick={limparValoresImportadosSemana}
                    className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                  >
                    {limpandoSemana
                      ? "Limpando..."
                      : lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                        ? "Limpar Liquidez Venda"
                        : `Limpar SEM${importacaoSemana.semana}`}
                  </Button>
                </div>
              </div>

              {importacaoSemana.mensagem && (
                <div className="rounded-md border border-green-500/30 bg-green-950/20 p-4 text-green-300">
                  {importacaoSemana.mensagem}
                </div>
              )}

              {importacaoSemana.erro && (
                <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                  {importacaoSemana.erro}
                </div>
              )}
            </div>
          )}

          {importacaoSemana.etapa === "lendo" && (
            <div className="py-10 text-center text-gray-300">
              Lendo e conferindo o relatório...
            </div>
          )}

          {(importacaoSemana.etapa === "conferencia" || importacaoSemana.etapa === "importando") && (() => {
            const cidadeSelecionada = LOJAS.find((loja) => loja.id === lojaId)?.nome || "";
            const cidadeRelatorioNormalizada = normalizarTextoImportacao(importacaoSemana.cidadeRelatorio);
            const cidadeSelecionadaNormalizada = normalizarTextoImportacao(cidadeSelecionada);
            const cidadeDiferente =
              !!cidadeRelatorioNormalizada &&
              !cidadeSelecionadaNormalizada.includes(cidadeRelatorioNormalizada) &&
              !cidadeRelatorioNormalizada.includes(cidadeSelecionadaNormalizada);

            const gruposPorFuncionario = new Map<number, ItemRelatorioImportacao[]>();
            for (const item of importacaoSemana.itens) {
              if (item.status === "ignorado") continue;
              const idEfetivo = Number(
                item.funcionarioId ||
                  (item.status === "possivel" && Number(item.scoreCandidato) === 1
                    ? item.candidatoId
                    : 0)
              );
              if (!idEfetivo) continue;
              const grupo = gruposPorFuncionario.get(idEfetivo) || [];
              grupo.push(item);
              gruposPorFuncionario.set(idEfetivo, grupo);
            }

            const conflitosFuncao = Array.from(gruposPorFuncionario.entries())
              .map(([funcionarioId, itens]) => {
                const venda = itens.find((item) => item.funcaoRelatorio === "vendedor");
                const mecanica = itens.find((item) => item.funcaoRelatorio === "mecanico");
                if (!venda || !mecanica) return null;
                const funcionario = funcionariosImportaveis.find(
                  (f: any) => Number(f.id) === Number(funcionarioId)
                );
                return { funcionarioId, funcionario, venda, mecanica };
              })
              .filter(Boolean) as Array<{
                funcionarioId: number;
                funcionario: any;
                venda: ItemRelatorioImportacao;
                mecanica: ItemRelatorioImportacao;
              }>;

            const idsComConflito = new Set(
              conflitosFuncao.map((conflito) => Number(conflito.funcionarioId))
            );

            const prontos = importacaoSemana.itens.filter((item) => {
              const idEfetivo = Number(item.funcionarioId || item.candidatoId || 0);
              return item.status === "ok" && !idsComConflito.has(idEfetivo);
            });
            const quantidadeProntos = new Set([
              ...prontos.map((item) => Number(item.funcionarioId)),
              ...conflitosFuncao.map((conflito) => Number(conflito.funcionarioId)),
            ]).size;

            const divergencias = importacaoSemana.itens.filter((item) => {
              const idEfetivo = Number(item.funcionarioId || item.candidatoId || 0);
              return (
                (item.status === "possivel" || item.status === "nao_cadastrado") &&
                !idsComConflito.has(idEfetivo)
              );
            });
            const ignorados = importacaoSemana.itens.filter((item) => item.status === "ignorado");
            const campoSemana = campoLiquidezSemanaVisual(importacaoSemana.semana) as keyof LinhaComQuadrante;
            const existentesComValor = prontos.filter((item) => {
              const linha = linhas.find(
                (l) => Number(l.funcionarioId) === Number(item.funcionarioId)
              );
              return Number(linha?.[campoSemana] || 0) > 0;
            });

            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Arquivo</p>
                    <p className="font-semibold break-all">{importacaoSemana.arquivoNome}</p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Período</p>
                    <p className="font-semibold">{importacaoSemana.periodo || "Não identificado"}</p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Loja do relatório</p>
                    <p className={cidadeDiferente ? "font-semibold text-red-400" : "font-semibold text-green-400"}>
                      {importacaoSemana.cidadeRelatorio || "Não identificada"}
                    </p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Prontos</p>
                    <p className="font-semibold text-green-400">{quantidadeProntos}</p>
                  </div>
                </div>

                {cidadeDiferente && (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-4 text-red-300">
                    Atenção: o relatório parece ser de <strong>{importacaoSemana.cidadeRelatorio}</strong>, mas a folha aberta é <strong>{cidadeSelecionada}</strong>. A importação fica bloqueada para evitar lançamento na loja errada.
                  </div>
                )}

                {existentesComValor.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-yellow-950/20 p-4 text-yellow-200">
                    {existentesComValor.length} funcionário(s) já possuem valor {lojaId === 4 && usaMetaMensal(lojaId, ano, mes) ? "na liquidez mensal" : `na SEM${importacaoSemana.semana}`}. Ao confirmar, somente esses valores encontrados no relatório serão substituídos.
                  </div>
                )}

                {conflitosFuncao.length > 0 && (
                  <div className="rounded-md border border-orange-400/40 bg-orange-950/15 p-4">
                    <div className="mb-3">
                      <p className="font-semibold text-orange-300">Mais de uma função na mesma semana</p>
                      <p className="mt-1 text-sm text-gray-400">
                        O mesmo funcionário apareceu em VENDA e MECÂNICA. O sistema vai somar as duas liquidações na mesma célula e calcular cada comissão separadamente pela regra da função.
                      </p>
                    </div>
                    <div className="space-y-3">
                      {conflitosFuncao.map((conflito) => {
                        const total = Number(conflito.venda.valor || 0) + Number(conflito.mecanica.valor || 0);
                        return (
                          <div
                            key={`conflito-${conflito.funcionarioId}`}
                            className="rounded-md border border-orange-400/20 bg-fr-090909 p-3"
                          >
                            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                              <div>
                                <p className="font-semibold text-white">
                                  {conflito.funcionario?.nome || conflito.venda.nomeRelatorio}
                                </p>
                                <div className="mt-2 space-y-1 text-sm">
                                  <p className="text-fri-f2d675">VENDA • R$ {money(conflito.venda.valor)}</p>
                                  <p className="text-orange-300">MECÂNICA • R$ {money(conflito.mecanica.valor)}</p>
                                </div>
                              </div>
                              <div className="rounded-lg border border-orange-400/25 bg-orange-500/[0.06] px-4 py-3 text-right">
                                <p className="text-[10px] uppercase tracking-wider text-gray-500">Total na célula</p>
                                <p className="font-bold text-green-400">R$ {money(total)}</p>
                                <p className="mt-1 text-[10px] font-bold uppercase tracking-wider text-orange-300">2 funções</p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <p className="font-semibold text-fri-d4af37">Funcionários encontrados</p>
                    <span className="text-xs text-gray-400">LIQ. S/ PNEUS</span>
                  </div>
                  <div className="space-y-2">
                    {prontos.length === 0 ? (
                      <p className="text-sm text-gray-400">Nenhum funcionário pronto ainda.</p>
                    ) : (
                      prontos.map((item) => (
                        <div key={item.id} className="grid grid-cols-1 md:grid-cols-[1fr_auto_auto] gap-3 items-center border-b border-fr-d4af37/10 pb-2">
                          <div>
                            <p className="font-semibold text-white">{item.funcionarioNome}</p>
                            {normalizarTextoImportacao(item.nomeRelatorio) !== normalizarTextoImportacao(item.funcionarioNome) && (
                              <p className="text-xs text-gray-500">Relatório: {item.nomeRelatorio}</p>
                            )}
                          </div>
                          <span className="text-xs uppercase text-gray-400">
                            {linhas.find(
                              (linha) =>
                                Number(linha.funcionarioId) === Number(item.funcionarioId)
                            )?.funcao === "gerente"
                              ? "gerente • VENDA"
                              : item.funcaoRelatorio}
                          </span>
                          <span className="font-bold text-green-400">R$ {money(item.valor)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {divergencias.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-fr-0b0b0b p-4">
                    <p className="font-semibold text-yellow-300 mb-3">Divergências do relatório</p>
                    <div className="space-y-3">
                      {divergencias.map((item) => (
                        <div key={item.id} className="rounded-md border border-yellow-500/20 bg-gray-950 p-3">
                          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                            <div>
                              <p className="font-semibold text-white">{item.nomeRelatorio}</p>
                              <p className="text-xs text-gray-400">
                                {item.funcaoRelatorio === "vendedor" ? "VENDA" : "MECÂNICA"} • R$ {money(item.valor)}
                              </p>
                              {item.status === "possivel" && item.candidatoNome && (
                                <p className="text-sm text-yellow-200 mt-1">
                                  {Number(item.scoreCandidato) === 1 ? (
                                    itemExigeTrocaFuncao(item) ? (
                                      <>
                                        Já existe este funcionário no cadastro: <strong>{item.candidatoNome}</strong>. A função atual é <strong>{labelFuncaoFuncionario(candidatoImportacaoPorId(item)?.funcao, lojaId)}</strong>. Confirme a troca para {item.funcaoRelatorio === "vendedor" ? "Vendedor" : "Mecânico"} antes de importar.
                                      </>
                                    ) : (
                                      <>Já existe este funcionário no cadastro: <strong>{item.candidatoNome}</strong>. O bloco do relatório está diferente; confirme o vínculo desta semana.</>
                                    )
                                  ) : (
                                    <>Possível correspondência: <strong>{item.candidatoNome}</strong></>
                                  )}
                                </p>
                              )}
                              {item.status === "nao_cadastrado" && (
                                <p className="text-sm text-yellow-200 mt-1">Não encontrei este funcionário no cadastro da loja.</p>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {item.status === "possivel" && item.candidatoId && (
                                itemExigeTrocaFuncao(item) ? (
                                  <Button
                                    type="button"
                                    className="bg-orange-400 text-black hover:bg-orange-300"
                                    onClick={() => irParaTrocarFuncaoExistente(item)}
                                  >
                                    Abrir cadastro / trocar função
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                                    onClick={() => vincularItemImportacao(item.id, Number(item.candidatoId))}
                                  >
                                    {Number(item.scoreCandidato) === 1 ? "Usar cadastro existente" : "Sim, vincular"}
                                  </Button>
                                )
                              )}
                              {!itemExigeTrocaFuncao(item) && (
                                <select
                                  defaultValue=""
                                  onChange={(e) => {
                                    const funcionarioId = Number(e.target.value);
                                    if (!funcionarioId) return;
                                    vincularItemImportacao(item.id, funcionarioId);
                                  }}
                                  className="h-10 min-w-[260px] rounded-md border border-fr-d4af37/30 bg-fr-111111 px-3 text-sm text-white outline-none focus:border-fr-d4af37/60 focus:ring-2 focus:ring-fr-d4af37/10"
                                >
                                  <option value="">Selecionar funcionário cadastrado</option>
                                  {funcionariosSelecionaveisParaItem(item).map((funcionario: any) => (
                                    <option key={funcionario.id} value={funcionario.id}>
                                      {funcionario.nome}
                                    </option>
                                  ))}
                                </select>
                              )}

                              {!itemExigeTrocaFuncao(item) &&
                                !(item.status === "possivel" && Number(item.scoreCandidato) === 1 && item.candidatoId) && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="border-fr-d4af37/20 text-fri-d4af37"
                                  onClick={() => irParaCadastrarFuncionario(item)}
                                >
                                  Cadastrar funcionário
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                onClick={() => ignorarItemImportacao(item.id)}
                              >
                                Ignorar
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {funcionariosAusentesNoRelatorio.length > 0 && (
                  <div className="rounded-md border border-orange-500/30 bg-fr-0b0b0b p-4">
                    <p className="font-semibold text-orange-300 mb-2">Cadastrados que não aparecem no relatório</p>
                    <p className="text-xs text-gray-400 mb-3">
                      Eles continuarão com R$ 0,00 {lojaId === 4 && usaMetaMensal(lojaId, ano, mes) ? "na liquidez mensal" : "nesta semana"} se você prosseguir. Se alguém não deveria mais estar ativo, abra o cadastro para revisar/inativar.
                    </p>
                    <div className="space-y-2">
                      {funcionariosAusentesNoRelatorio.map((funcionario: any) => (
                        <div key={funcionario.id} className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-orange-500/10 pb-2">
                          <div>
                            <p className="font-semibold">{funcionario.nome}</p>
                            <p className="text-xs text-gray-400">{funcionario.funcao}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm text-gray-400">Manter R$ 0,00</span>
                            <Button
                              type="button"
                              variant="outline"
                              className="border-orange-500/30 text-orange-300"
                              onClick={() => irParaCadastroExistente(funcionario)}
                            >
                              Ver cadastro / inativar
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {ignorados.length > 0 && (
                  <div className="text-xs text-gray-500">
                    {ignorados.length} linha(s) do relatório serão ignoradas nesta importação.
                  </div>
                )}

                {importacaoSemana.erro && (
                  <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                    {importacaoSemana.erro}
                  </div>
                )}

                <DialogFooter className="gap-2 sm:gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={importacaoSemana.etapa === "importando"}
                    onClick={() => setImportacaoSemana(criarImportacaoInicial(importacaoSemana.semana))}
                  >
                    Escolher outro arquivo
                  </Button>
                  <Button
                    type="button"
                    className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                    disabled={
                      cidadeDiferente ||
                      quantidadeProntos === 0 ||
                      divergencias.length > 0 ||
                      importacaoSemana.etapa === "importando"
                    }
                    onClick={confirmarImportacaoSemana}
                  >
                    {importacaoSemana.etapa === "importando"
                      ? "Importando..."
                      : lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                        ? `Importar Liquidez (${quantidadeProntos})`
                        : `Importar SEM${importacaoSemana.semana} (${quantidadeProntos})`}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}

          {importacaoSemana.etapa === "sucesso" && (
            <div className="space-y-5">
              <div className="rounded-md border border-green-500/30 bg-green-950/20 p-6 text-center">
                <p className="text-green-400 font-bold text-lg">Importação concluída</p>
                <p className="text-gray-300 mt-2">{importacaoSemana.mensagem}</p>
                <p className="text-xs text-gray-500 mt-3">
                  Vendedores e mecânicos foram recalculados automaticamente. Alinhadores permanecem com lançamento mensal manual.
                </p>
              </div>
              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={limpandoSemana || mesFechado}
                  onClick={limparValoresImportadosSemana}
                  className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                >
                  {limpandoSemana
                    ? "Limpando..."
                    : lojaId === 4 && usaMetaMensal(lojaId, ano, mes)
                      ? "Limpar Liquidez Venda"
                      : `Limpar SEM${importacaoSemana.semana}`}
                </Button>
                <Button
                  type="button"
                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                  onClick={fecharImportacaoSemana}
                >
                  Concluir
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={importacaoAdiantamento.open}
        onOpenChange={(open) => {
          if (!open && importacaoAdiantamento.etapa !== "importando") {
            fecharImportacaoAdiantamento();
          }
        }}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-5xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              Importar adiantamentos — PDF
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              O sistema usa o Valor Líquido do recibo de adiantamento — exatamente o valor que o funcionário recebeu. Esta importação altera somente a coluna Adiant.
            </DialogDescription>
          </DialogHeader>

          {importacaoAdiantamento.etapa === "arquivo" && (
            <div className="space-y-4">
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-5">
                <Label className="text-gray-300 block mb-3">Arquivo de adiantamento (.pdf)</Label>
                <Input
                  type="file"
                  accept=".pdf,application/pdf"
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                  onChange={(e) => processarPdfAdiantamento(e.target.files?.[0] || null)}
                />
                <div className="mt-3 space-y-1 text-xs text-gray-500">
                  <p>• Usa o Valor Líquido do recibo, não o adiantamento bruto.</p>
                  <p>• Provisão de empréstimo CLT já fica refletida no líquido recebido.</p>
                  <p>• INSS, Holerite e Vale não são alterados por esta importação.</p>
                  <p>• Funcionários que não estiverem no PDF permanecem como estão e serão mostrados para conferência.</p>
                  <p>• Funcionário encontrado no PDF e não cadastrado poderá ser enviado direto para o cadastro.</p>
                </div>

                <div className="mt-4 flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={limpandoAdiantamento || mesFechado}
                    onClick={limparValoresImportadosAdiantamento}
                    className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                  >
                    {limpandoAdiantamento ? "Limpando..." : "Limpar Adiantamentos"}
                  </Button>
                </div>
              </div>

              {importacaoAdiantamento.mensagem && (
                <div className="rounded-md border border-green-500/30 bg-green-950/20 p-4 text-green-300">
                  {importacaoAdiantamento.mensagem}
                </div>
              )}

              {importacaoAdiantamento.erro && (
                <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                  {importacaoAdiantamento.erro}
                </div>
              )}
            </div>
          )}

          {importacaoAdiantamento.etapa === "lendo" && (
            <div className="py-10 text-center text-gray-300">
              Lendo o PDF e localizando os valores líquidos...
            </div>
          )}

          {(importacaoAdiantamento.etapa === "conferencia" ||
            importacaoAdiantamento.etapa === "importando") && (() => {
            const cidadeSelecionada = LOJAS.find((loja) => loja.id === lojaId)?.nome || "";
            const cidadeRelatorioNormalizada = normalizarTextoImportacao(
              importacaoAdiantamento.cidadeRelatorio
            );
            const cidadeSelecionadaNormalizada = normalizarTextoImportacao(cidadeSelecionada);
            const cidadeDiferente =
              !!cidadeRelatorioNormalizada &&
              !cidadeSelecionadaNormalizada.includes(cidadeRelatorioNormalizada) &&
              !cidadeRelatorioNormalizada.includes(cidadeSelecionadaNormalizada);

            const competenciaDiferente =
              (importacaoAdiantamento.competenciaMes !== null &&
                Number(importacaoAdiantamento.competenciaMes) !== Number(mes)) ||
              (importacaoAdiantamento.competenciaAno !== null &&
                Number(importacaoAdiantamento.competenciaAno) !== Number(ano));

            const prontos = importacaoAdiantamento.itens.filter(
              (item) => item.status === "ok"
            );
            const divergencias = importacaoAdiantamento.itens.filter(
              (item) => item.status === "possivel" || item.status === "nao_cadastrado"
            );
            const ignorados = importacaoAdiantamento.itens.filter(
              (item) => item.status === "ignorado"
            );
            const existentesComValor = prontos.filter((item) => {
              const linha = linhas.find(
                (l) => Number(l.funcionarioId) === Number(item.funcionarioId)
              );
              return Number(linha?.adiant || 0) > 0;
            });

            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Arquivo</p>
                    <p className="font-semibold break-all">{importacaoAdiantamento.arquivoNome}</p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Competência</p>
                    <p className={competenciaDiferente ? "font-semibold text-red-400" : "font-semibold text-green-400"}>
                      {importacaoAdiantamento.competencia || "Não identificada"}
                    </p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Loja do PDF</p>
                    <p className={cidadeDiferente ? "font-semibold text-red-400" : "font-semibold text-green-400"}>
                      {importacaoAdiantamento.cidadeRelatorio || "Não identificada"}
                    </p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Prontos</p>
                    <p className="font-semibold text-green-400">{prontos.length}</p>
                  </div>
                </div>

                {cidadeDiferente && (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-4 text-red-300">
                    O PDF parece ser de <strong>{importacaoAdiantamento.cidadeRelatorio}</strong>, mas a folha aberta é <strong>{cidadeSelecionada}</strong>. A importação foi bloqueada para evitar lançamento na loja errada.
                  </div>
                )}

                {competenciaDiferente && (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-4 text-red-300">
                    O PDF é da competência <strong>{importacaoAdiantamento.competencia}</strong>, mas a folha aberta está em <strong>{String(mes).padStart(2, "0")}/{ano}</strong>. A importação foi bloqueada.
                  </div>
                )}

                {existentesComValor.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-yellow-950/20 p-4 text-yellow-200">
                    {existentesComValor.length} funcionário(s) já possuem Adiant. preenchido. Ao confirmar, somente os funcionários encontrados no PDF terão esse campo substituído.
                  </div>
                )}

                <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <p className="font-semibold text-fri-d4af37">Valores encontrados</p>
                    <span className="text-xs text-gray-400">Valor Líquido recebido</span>
                  </div>
                  <div className="space-y-2">
                    {prontos.length === 0 ? (
                      <p className="text-sm text-gray-400">Nenhum funcionário pronto ainda.</p>
                    ) : (
                      prontos.map((item) => (
                        <div
                          key={item.id}
                          className="grid grid-cols-1 md:grid-cols-[1fr_auto_auto] gap-3 items-center border-b border-fr-d4af37/10 pb-2"
                        >
                          <div>
                            <p className="font-semibold text-white">{item.funcionarioNome}</p>
                            {normalizarTextoImportacao(item.nomePdf) !==
                              normalizarTextoImportacao(item.funcionarioNome) && (
                              <p className="text-xs text-gray-500">PDF: {item.nomePdf}</p>
                            )}
                          </div>
                          <span className="text-xs text-gray-500">pág. {item.pagina}</span>
                          <span className="font-bold text-green-400">R$ {money(item.valorLiquido)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {divergencias.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-fr-0b0b0b p-4">
                    <p className="font-semibold text-yellow-300 mb-3">Divergências de nomes</p>
                    <div className="space-y-4">
                      {divergencias.map((item) => (
                        <div key={item.id} className="rounded-md border border-yellow-500/20 bg-gray-950 p-3">
                          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                            <div>
                              <p className="font-semibold">{item.nomePdf}</p>
                              <p className="text-sm text-green-400">R$ {money(item.valorLiquido)}</p>
                              {item.status === "possivel" && item.candidatoNome ? (
                                <p className="text-xs text-yellow-200 mt-1">
                                  Possível correspondência: {item.candidatoNome}
                                </p>
                              ) : (
                                <p className="text-xs text-red-300 mt-1">Não encontrado na folha atual.</p>
                              )}
                            </div>

                            <div className="flex flex-wrap gap-2">
                              {item.candidatoId && (
                                <Button
                                  type="button"
                                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                                  onClick={() => vincularItemAdiantamento(item.id, Number(item.candidatoId))}
                                >
                                  Vincular a {item.candidatoNome}
                                </Button>
                              )}

                              <Select
                                onValueChange={(value) =>
                                  vincularItemAdiantamento(item.id, Number(value))
                                }
                              >
                                <SelectTrigger className="w-[220px] bg-fr-111111 border-fr-d4af37/20 text-white">
                                  <SelectValue placeholder="Escolher funcionário" />
                                </SelectTrigger>
                                <SelectContent className="bg-fr-0b0b0b border-fr-d4af37/20 max-h-72">
                                  {linhas.map((linha) => (
                                    <SelectItem
                                      key={linha.funcionarioId}
                                      value={String(linha.funcionarioId)}
                                      className="text-white"
                                    >
                                      {linha.nome}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>

                              <Button
                                type="button"
                                variant="outline"
                                className="border-fr-d4af37/20 text-fri-d4af37"
                                onClick={() => irParaCadastrarFuncionarioAdiantamento(item)}
                              >
                                Cadastrar funcionário
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                onClick={() => ignorarItemAdiantamento(item.id)}
                              >
                                Ignorar
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {funcionariosAusentesNoPdfAdiantamento.length > 0 && (
                  <div className="rounded-md border border-orange-500/30 bg-fr-0b0b0b p-4">
                    <p className="font-semibold text-orange-300 mb-2">
                      Cadastrados que não aparecem no PDF de adiantamento
                    </p>
                    <p className="text-xs text-gray-400 mb-3">
                      Nenhum valor será alterado para essas pessoas. Se for funcionário PJ, pode
                      continuar normalmente. Se for CLT e deveria estar no arquivo, revise o cadastro
                      ou confirme se o PDF está completo.
                    </p>

                    <div className="space-y-2">
                      {funcionariosAusentesNoPdfAdiantamento.map((funcionario) => (
                        <div
                          key={funcionario.funcionarioId}
                          className="flex flex-col md:flex-row md:items-center justify-between gap-2 border-b border-orange-500/10 pb-2"
                        >
                          <div>
                            <p className="font-semibold">{funcionario.nome}</p>
                            <p className="text-xs text-gray-400">{funcionario.funcao}</p>
                          </div>

                          <div className="flex items-center gap-2">
                            <span className="text-sm text-gray-400">
                              Manter como está
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              className="border-orange-500/30 text-orange-300"
                              onClick={() =>
                                irParaCadastroExistenteAdiantamento(funcionario)
                              }
                            >
                              Ver cadastro / inativar
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {ignorados.length > 0 && (
                  <div className="text-xs text-gray-500">
                    {ignorados.length} funcionário(s) do PDF serão ignorados nesta importação.
                  </div>
                )}

                {importacaoAdiantamento.erro && (
                  <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                    {importacaoAdiantamento.erro}
                  </div>
                )}

                <DialogFooter className="gap-2 sm:gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={importacaoAdiantamento.etapa === "importando"}
                    onClick={() => setImportacaoAdiantamento(criarImportacaoAdiantamentoInicial())}
                  >
                    Escolher outro PDF
                  </Button>
                  <Button
                    type="button"
                    className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                    disabled={
                      cidadeDiferente ||
                      competenciaDiferente ||
                      prontos.length === 0 ||
                      importacaoAdiantamento.etapa === "importando"
                    }
                    onClick={confirmarImportacaoAdiantamento}
                  >
                    {importacaoAdiantamento.etapa === "importando"
                      ? "Importando..."
                      : `Importar Adiant. (${prontos.length})`}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}

          {importacaoAdiantamento.etapa === "sucesso" && (
            <div className="space-y-5">
              <div className="rounded-md border border-green-500/30 bg-green-950/20 p-6 text-center">
                <p className="text-green-400 font-bold text-lg">Adiantamentos importados</p>
                <p className="text-gray-300 mt-2">{importacaoAdiantamento.mensagem}</p>
                <p className="text-xs text-gray-500 mt-3">
                  Somente a coluna Adiant. foi alterada. Uma futura importação da folha mensal não deverá sobrescrever esses valores.
                </p>
              </div>
              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={limpandoAdiantamento || mesFechado}
                  onClick={limparValoresImportadosAdiantamento}
                  className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                >
                  {limpandoAdiantamento ? "Limpando..." : "Limpar Adiantamentos"}
                </Button>
                <Button
                  type="button"
                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                  onClick={fecharImportacaoAdiantamento}
                >
                  Concluir
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={importacaoHolerite.open}
        onOpenChange={(open) => {
          if (!open && importacaoHolerite.etapa !== "importando") {
            fecharImportacaoHolerite();
          }
        }}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-5xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              Importar Folha Mensal — PDF
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              Preenche INSS e Holerite pelo PDF. Empréstimo CLT vai para o Vale somente para Vendedor, Mecânico e para o alinhador Milton de Blumenau. Nas demais funções, o empréstimo é ignorado. O Adiant. do dia 20 nunca é alterado por esta importação.
            </DialogDescription>
          </DialogHeader>

          {importacaoHolerite.etapa === "arquivo" && (
            <div className="space-y-4">
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-5">
                <Label className="text-gray-300 block mb-3">Folha Mensal (.pdf)</Label>
                <Input
                  type="file"
                  accept=".pdf,application/pdf"
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                  onChange={(e) => processarPdfHolerite(e.target.files?.[0] || null)}
                />
                <div className="mt-3 space-y-1 text-xs text-gray-500">
                  <p>• INSS: usa somente a rubrica principal código 998 — I.N.S.S.</p>
                  <p>• Holerite: usa o Valor Líquido efetivamente recebido.</p>
                  <p>• Vale: importa somente DESC. EMP. CRED. TRAB Nº ...</p>
                  <p>• PROVISÃO e ESTORNO de empréstimo são ignorados.</p>
                  <p>• DESC.ADIANT.SALARIAL é ignorado: o Adiant. já veio do recibo do dia 20.</p>
                  <p>• Reimportar o mesmo mês substitui apenas empréstimos criados pelo PDF; vales manuais permanecem.</p>
                </div>

                <div className="mt-4 flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={limpandoHolerite || mesFechado}
                    onClick={limparValoresImportadosHolerite}
                    className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                  >
                    {limpandoHolerite ? "Limpando..." : "Limpar Folha importada"}
                  </Button>
                </div>
              </div>

              {importacaoHolerite.mensagem && (
                <div className="rounded-md border border-green-500/30 bg-green-950/20 p-4 text-green-300">
                  {importacaoHolerite.mensagem}
                </div>
              )}

              {importacaoHolerite.erro && (
                <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                  {importacaoHolerite.erro}
                </div>
              )}
            </div>
          )}

          {importacaoHolerite.etapa === "lendo" && (
            <div className="py-10 text-center text-gray-300">
              Lendo a Folha Mensal e conferindo INSS, líquido e empréstimos CLT...
            </div>
          )}

          {(importacaoHolerite.etapa === "conferencia" ||
            importacaoHolerite.etapa === "importando") && (() => {
            const cidadeSelecionada = LOJAS.find((loja) => loja.id === lojaId)?.nome || "";
            const cidadeRelatorioNormalizada = normalizarTextoImportacao(
              importacaoHolerite.cidadeRelatorio
            );
            const cidadeSelecionadaNormalizada = normalizarTextoImportacao(cidadeSelecionada);
            const cidadeDiferente =
              !!cidadeRelatorioNormalizada &&
              !cidadeSelecionadaNormalizada.includes(cidadeRelatorioNormalizada) &&
              !cidadeRelatorioNormalizada.includes(cidadeSelecionadaNormalizada);

            const competenciaDiferente =
              (importacaoHolerite.competenciaMes !== null &&
                Number(importacaoHolerite.competenciaMes) !== Number(mes)) ||
              (importacaoHolerite.competenciaAno !== null &&
                Number(importacaoHolerite.competenciaAno) !== Number(ano));

            const prontos = importacaoHolerite.itens.filter(
              (item) => item.status === "ok"
            );
            const divergencias = importacaoHolerite.itens.filter(
              (item) => item.status === "possivel" || item.status === "nao_cadastrado"
            );
            const ignorados = importacaoHolerite.itens.filter(
              (item) => item.status === "ignorado"
            );
            const totalEmprestimosDetectados = prontos.reduce(
              (acc, item) => acc + item.emprestimos.length,
              0
            );
            const totalEmprestimos = prontos.reduce((acc, item) => {
              const linha = linhas.find(
                (l) => Number(l.funcionarioId) === Number(item.funcionarioId)
              );
              return acc + (linha && deveImportarEmprestimoClt(linha) ? item.emprestimos.length : 0);
            }, 0);
            const totalEmprestimosIgnorados = Math.max(
              0,
              totalEmprestimosDetectados - totalEmprestimos
            );
            const existentesComValor = prontos.filter((item) => {
              const linha = linhas.find(
                (l) => Number(l.funcionarioId) === Number(item.funcionarioId)
              );
              return Number(linha?.inss || 0) > 0 || Number(linha?.holerite || 0) > 0;
            });

            return (
              <div className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Arquivo</p>
                    <p className="font-semibold break-all">{importacaoHolerite.arquivoNome}</p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Competência</p>
                    <p className={competenciaDiferente ? "font-semibold text-red-400" : "font-semibold text-green-400"}>
                      {importacaoHolerite.competencia || "Não identificada"}
                    </p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Loja do PDF</p>
                    <p className={cidadeDiferente ? "font-semibold text-red-400" : "font-semibold text-green-400"}>
                      {importacaoHolerite.cidadeRelatorio || "Não identificada"}
                    </p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Funcionários prontos</p>
                    <p className="font-semibold text-green-400">{prontos.length}</p>
                  </div>
                  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-3">
                    <p className="text-xs text-gray-400">Empréstimos CLT a lançar</p>
                    <p className="font-semibold text-yellow-300">{totalEmprestimos}</p>
                    {totalEmprestimosIgnorados > 0 && (
                      <p className="mt-1 text-[10px] text-gray-500">
                        {totalEmprestimosIgnorados} ignorado(s) pela função
                      </p>
                    )}
                  </div>
                </div>

                {cidadeDiferente && (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-4 text-red-300">
                    O PDF parece ser de <strong>{importacaoHolerite.cidadeRelatorio}</strong>, mas a folha aberta é <strong>{cidadeSelecionada}</strong>. A importação foi bloqueada.
                  </div>
                )}

                {competenciaDiferente && (
                  <div className="rounded-md border border-red-500/40 bg-red-950/30 p-4 text-red-300">
                    O PDF é da competência <strong>{importacaoHolerite.competencia}</strong>, mas a folha aberta está em <strong>{String(mes).padStart(2, "0")}/{ano}</strong>. A importação foi bloqueada.
                  </div>
                )}

                {existentesComValor.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-yellow-950/20 p-4 text-yellow-200">
                    {existentesComValor.length} funcionário(s) já possuem INSS ou Holerite preenchido. Ao confirmar, esses dois campos serão atualizados pelo PDF. O Adiant. não será tocado.
                  </div>
                )}

                <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <p className="font-semibold text-fri-d4af37">Valores encontrados</p>
                    <span className="text-xs text-gray-400">
                      INSS + Valor Líquido + Empréstimos CLT
                    </span>
                  </div>

                  <div className="space-y-2">
                    {prontos.length === 0 ? (
                      <p className="text-sm text-gray-400">Nenhum funcionário pronto ainda.</p>
                    ) : (
                      prontos.map((item) => {
                        const totalEmprestimoItem = item.emprestimos.reduce(
                          (acc, emprestimo) => acc + Number(emprestimo.valor || 0),
                          0
                        );
                        const linhaFuncionario = linhas.find(
                          (linha) => Number(linha.funcionarioId) === Number(item.funcionarioId)
                        );
                        const importaEmprestimoClt = !!linhaFuncionario &&
                          deveImportarEmprestimoClt(linhaFuncionario);

                        return (
                          <div
                            key={item.id}
                            className="rounded border border-green-500/20 bg-green-950/10 p-3"
                          >
                            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
                              <div>
                                <p className="font-semibold text-white">
                                  {item.funcionarioNome}
                                </p>
                                {normalizarNomeImportacao(item.nomePdf) !==
                                  normalizarNomeImportacao(item.funcionarioNome || "") && (
                                  <p className="text-xs text-gray-500">
                                    PDF: {item.nomePdf}
                                  </p>
                                )}
                                <p className="text-xs text-gray-500">
                                  Página {item.pagina}
                                </p>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm min-w-[420px]">
                                <div className="rounded bg-gray-950/60 px-3 py-2">
                                  <p className="text-xs text-gray-500">INSS</p>
                                  <p className="font-bold text-red-300">
                                    {formatarMoeda(item.inss)}
                                  </p>
                                </div>
                                <div className="rounded bg-gray-950/60 px-3 py-2">
                                  <p className="text-xs text-gray-500">Holerite líquido</p>
                                  <p className="font-bold text-green-400">
                                    {formatarMoeda(item.valorLiquido)}
                                  </p>
                                </div>
                                <div className="rounded bg-gray-950/60 px-3 py-2">
                                  <p className="text-xs text-gray-500">Empréstimo CLT</p>
                                  {item.emprestimos.length === 0 ? (
                                    <p className="font-bold text-gray-400">0 • {formatarMoeda(0)}</p>
                                  ) : importaEmprestimoClt ? (
                                    <p className="font-bold text-yellow-300">
                                      {item.emprestimos.length} • {formatarMoeda(totalEmprestimoItem)}
                                    </p>
                                  ) : (
                                    <div>
                                      <p className="font-bold text-gray-400">
                                        {item.emprestimos.length} • {formatarMoeda(totalEmprestimoItem)}
                                      </p>
                                      <p className="text-[10px] font-semibold text-gray-500">
                                        Ignorado pela função
                                      </p>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>

                            {item.emprestimos.length > 0 && (
                              <div
                                className={`mt-3 rounded border p-3 ${
                                  importaEmprestimoClt
                                    ? "border-yellow-500/20 bg-yellow-950/10"
                                    : "border-gray-700/40 bg-gray-950/30"
                                }`}
                              >
                                <p
                                  className={`text-xs font-semibold mb-2 ${
                                    importaEmprestimoClt ? "text-yellow-300" : "text-gray-400"
                                  }`}
                                >
                                  Discriminação dos empréstimos
                                  {!importaEmprestimoClt && " • não será lançado no Vale"}
                                </p>
                                <div className="space-y-1">
                                  {item.emprestimos.map((emprestimo, index) => (
                                    <div
                                      key={`${item.id}-${emprestimo.contrato}-${index}`}
                                      className="flex items-center justify-between gap-3 text-xs"
                                    >
                                      <span className="text-gray-300">
                                        Empréstimo CLT • {emprestimo.contrato}
                                      </span>
                                      <span className="font-semibold text-yellow-200">
                                        {formatarMoeda(emprestimo.valor)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {divergencias.length > 0 && (
                  <div className="rounded-md border border-yellow-500/30 bg-yellow-950/10 p-4">
                    <p className="font-semibold text-yellow-300 mb-3">
                      Funcionários do PDF que precisam de conferência ({divergencias.length})
                    </p>

                    <div className="space-y-3">
                      {divergencias.map((item) => (
                        <div
                          key={item.id}
                          className="rounded border border-yellow-500/20 bg-gray-950/50 p-3"
                        >
                          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                            <div>
                              <p className="font-semibold text-white">{item.nomePdf}</p>
                              <p className="text-xs text-gray-400">
                                INSS {formatarMoeda(item.inss)} • Holerite {formatarMoeda(item.valorLiquido)}
                              </p>
                              {item.status === "possivel" && item.candidatoNome ? (
                                <p className="text-xs text-yellow-300 mt-1">
                                  Possível cadastro: {item.candidatoNome}
                                </p>
                              ) : (
                                <p className="text-xs text-red-300 mt-1">
                                  Não encontrei este funcionário no cadastro da folha.
                                </p>
                              )}
                            </div>

                            <div className="flex flex-wrap gap-2">
                              {item.status === "possivel" && item.candidatoId && (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                                  onClick={() =>
                                    vincularItemHolerite(item.id, Number(item.candidatoId))
                                  }
                                >
                                  Sim, vincular
                                </Button>
                              )}

                              <Select
                                onValueChange={(value) =>
                                  vincularItemHolerite(item.id, Number(value))
                                }
                              >
                                <SelectTrigger className="w-[220px] border-fr-d4af37/20 bg-fr-111111 text-white">
                                  <SelectValue placeholder="Escolher funcionário" />
                                </SelectTrigger>
                                <SelectContent className="border-fr-d4af37/20 bg-fr-0b0b0b">
                                  {linhas
                                    .filter(
          (linha) =>
            linha.quadrante !== "supervisor_pj" &&
            linha.quadrante !== "supervisora_consultores_pj"
        )
                                    .map((linha) => (
                                      <SelectItem
                                        key={linha.funcionarioId}
                                        value={String(linha.funcionarioId)}
                                        className="text-white"
                                      >
                                        {linha.nome}
                                      </SelectItem>
                                    ))}
                                </SelectContent>
                              </Select>

                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => irParaCadastrarFuncionarioHolerite(item)}
                              >
                                Cadastrar funcionário
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => ignorarItemHolerite(item.id)}
                              >
                                Ignorar
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {funcionariosAusentesNoPdfHolerite.length > 0 && (
                  <div className="rounded-md border border-orange-500/30 bg-orange-950/10 p-4">
                    <p className="font-semibold text-orange-300 mb-2">
                      Cadastrados que não aparecem na Folha Mensal ({funcionariosAusentesNoPdfHolerite.length})
                    </p>
                    <p className="text-xs text-gray-400 mb-3">
                      Nada será zerado automaticamente. Pode ser PJ, admissão/saída no período ou PDF incompleto.
                    </p>

                    <div className="space-y-2">
                      {funcionariosAusentesNoPdfHolerite.map((funcionario) => (
                        <div
                          key={funcionario.funcionarioId}
                          className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 rounded border border-orange-500/20 bg-gray-950/50 p-3"
                        >
                          <div>
                            <p className="font-semibold text-white">{funcionario.nome}</p>
                            <p className="text-xs text-gray-500">{funcionario.funcao}</p>
                          </div>
                          <div className="flex gap-2">
                            <Button type="button" variant="ghost" size="sm">
                              Manter como está
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                irParaCadastroExistenteHolerite(funcionario)
                              }
                            >
                              Ver cadastro / inativar
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {ignorados.length > 0 && (
                  <div className="text-xs text-gray-500">
                    {ignorados.length} funcionário(s) do PDF serão ignorados nesta importação.
                  </div>
                )}

                <div className="rounded-md border border-green-500/20 bg-green-950/10 p-4 text-sm">
                  <p className="font-semibold text-green-300">Proteção do Adiantamento</p>
                  <p className="text-gray-300 mt-1">
                    Esta importação não grava nem recalcula a coluna Adiant. O valor líquido importado anteriormente pelo recibo do dia 20 permanece intacto.
                  </p>
                </div>

                {importacaoHolerite.erro && (
                  <div className="rounded-md border border-red-500/30 bg-red-950/30 p-4 text-red-300">
                    {importacaoHolerite.erro}
                  </div>
                )}

                <DialogFooter className="gap-2 sm:gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={importacaoHolerite.etapa === "importando"}
                    onClick={() => setImportacaoHolerite(criarImportacaoHoleriteInicial())}
                  >
                    Escolher outro arquivo
                  </Button>
                  <Button
                    type="button"
                    className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                    disabled={
                      cidadeDiferente ||
                      competenciaDiferente ||
                      prontos.length === 0 ||
                      importacaoHolerite.etapa === "importando"
                    }
                    onClick={confirmarImportacaoHolerite}
                  >
                    {importacaoHolerite.etapa === "importando"
                      ? "Importando..."
                      : `Importar Folha (${prontos.length})`}
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}

          {importacaoHolerite.etapa === "sucesso" && (
            <div className="space-y-5">
              <div className="rounded-md border border-green-500/30 bg-green-950/20 p-6 text-center">
                <p className="text-green-400 font-bold text-lg">
                  Folha Mensal importada
                </p>
                <p className="text-gray-300 mt-2">{importacaoHolerite.mensagem}</p>
                <p className="text-xs text-gray-500 mt-3">
                  INSS e Holerite foram atualizados; empréstimos CLT foram lançados no Vale. Adiantamento preservado.
                </p>
              </div>
              <DialogFooter className="gap-2 sm:gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={limpandoHolerite || mesFechado}
                  onClick={limparValoresImportadosHolerite}
                  className="border-red-500/35 bg-red-500/[0.04] text-red-300 hover:border-red-400/60 hover:bg-red-500/[0.10] hover:text-red-200 disabled:opacity-50"
                >
                  {limpandoHolerite ? "Limpando..." : "Limpar Folha importada"}
                </Button>
                <Button
                  type="button"
                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                  onClick={fecharImportacaoHolerite}
                >
                  Concluir
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>


      </Dialog>

      <Dialog
        open={!!funcionarioDetalheAtual}
        onOpenChange={(open) => {
          if (!open) {
            setFuncionarioDetalheId(null);
            setEditandoFuncionarioDetalhe(false);
            setTentouSalvarFuncionarioDetalhe(false);
            setFuncionarioEdicaoForm(criarFormEdicaoFuncionarioVazio());
          }
        }}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              {editandoFuncionarioDetalhe
                ? "Editar funcionário"
                : "Dados do funcionário"}
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              {editandoFuncionarioDetalhe
                ? "Todos os campos marcados com * são obrigatórios."
                : "Informações cadastradas no sistema."}
            </DialogDescription>
          </DialogHeader>

          {funcionarioDetalheAtual && (() => {
            const funcionario = funcionarioDetalheAtual as any;

            // FOLHA_STATUS_BOLETO_MODAL_V1
            const linhaFolhaDetalhe =
              linhas.find(
                (linha) =>
                  Number(
                    linha.funcionarioId
                  ) ===
                  Number(
                    funcionario.id
                  )
              ) || null;

            const statusBoletoDetalhe =
              getStatusBoletoLinha(
                linhaFolhaDetalhe
              );

            const Campo = ({ label, valor }: { label: string; valor: any }) => (
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
                <p className="text-xs text-gray-400 mb-1">{label}</p>
                <p className="text-white font-semibold break-words">{valor}</p>
              </div>
            );

            const classeCampo = (invalido: boolean) =>
              `bg-fr-0b0b0b text-white ${
                tentouSalvarFuncionarioDetalhe && invalido
                  ? "border-red-500 focus-visible:ring-red-500/30"
                  : "border-fr-d4af37/20"
              }`;

            if (editandoFuncionarioDetalhe) {
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <Label className="text-gray-300">
                        Nome completo <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        className={classeCampo(funcionarioEdicaoCamposInvalidos.nome)}
                        value={funcionarioEdicaoForm.nome}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            nome: e.target.value,
                          }))
                        }
                      />
                    </div>

                    <div>
                      <Label className="text-gray-300">
                        CPF <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        className={classeCampo(funcionarioEdicaoCamposInvalidos.cpf)}
                        value={funcionarioEdicaoForm.cpf}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            cpf: e.target.value,
                          }))
                        }
                      />
                    </div>

                    <div>
                      <Label className="text-gray-300">
                        PIX <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        className={classeCampo(funcionarioEdicaoCamposInvalidos.pix)}
                        value={funcionarioEdicaoForm.pix}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            pix: e.target.value,
                          }))
                        }
                      />
                    </div>

                    <div>
                      <Label className="text-gray-300">
                        Data de aniversário <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        type="date"
                        className={classeCampo(
                          funcionarioEdicaoCamposInvalidos.dataNascimento
                        )}
                        value={funcionarioEdicaoForm.dataNascimento}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            dataNascimento: e.target.value,
                          }))
                        }
                      />
                    </div>

                    <div>
                      <Label className="text-gray-300">
                        Função <span className="text-red-400">*</span>
                      </Label>
                      <div className="h-10 w-full rounded-md border border-fr-d4af37/20 bg-fr-0b0b0b px-3 py-2 text-sm text-white">
                        {labelFuncaoFuncionario(
                          funcionario.funcao,
                          Number(funcionario.lojaId ?? funcionario.loja_id ?? lojaId)
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        className="mt-2 w-full border-orange-400/30 bg-orange-500/[0.05] text-orange-300 hover:bg-orange-500/[0.10]"
                        onClick={() => {
                          if (typeof window !== "undefined") {
                            window.sessionStorage.setItem(
                              "folha-funcionario-abrir-id",
                              String(funcionario.id)
                            );
                            window.sessionStorage.setItem(
                              "folha-funcionario-abrir-loja-id",
                              String(funcionario.lojaId ?? funcionario.loja_id ?? lojaId)
                            );
                          }
                          irParaFuncionariosDaFolha(setLocation);
                        }}
                      >
                        Trocar função com histórico
                      </Button>
                    </div>

                    {funcionarioEdicaoForm.funcao === "consultor_vendas" && (
                      <div>
                        <Label className="text-gray-300">
                          Tipo de meta <span className="text-red-400">*</span>
                        </Label>
                        <select
                          className={`h-10 w-full rounded-md border px-3 py-2 text-sm ${classeCampo(
                            funcionarioEdicaoCamposInvalidos.tipoMeta
                          )}`}
                          value={funcionarioEdicaoForm.tipoMeta}
                          onChange={(e) =>
                            setFuncionarioEdicaoForm((prev) => ({
                              ...prev,
                              tipoMeta: e.target.value as TipoMetaFuncionario,
                            }))
                          }
                        >
                          {Number(
                            funcionario.lojaId ?? funcionario.loja_id ?? lojaId
                          ) === 5 ? (
                            <option value="meta2">Meta 2 - Mensal</option>
                          ) : (
                            <>
                              <option value="">Selecione</option>
                              <option value="meta1">Meta 1</option>
                              <option value="meta2">Meta 2</option>
                            </>
                          )}
                        </select>
                      </div>
                    )}

                    <div>
                      <Label className="text-gray-300">
                        Data de admissão <span className="text-red-400">*</span>
                      </Label>
                      <Input
                        type="date"
                        className={classeCampo(
                          funcionarioEdicaoCamposInvalidos.dataAdmissao
                        )}
                        value={funcionarioEdicaoForm.dataAdmissao}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            dataAdmissao: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>

                  <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.04] p-4">
                    <div className="mb-4">
                      <p className="text-sm font-bold text-fri-f2d675">
                        Jornada de trabalho
                      </p>
                      <p className="mt-1 text-xs leading-5 text-gray-400">
                        Cadastre a entrada fixa, o tempo obrigatório de almoço e a saída fixa.
                        O horário de início do almoço pode variar.
                      </p>
                    </div>

                    {/* FOLHA_PJ_EDITOR_V3 */}
                    <label className="mb-4 flex cursor-pointer items-start gap-3 rounded-xl border border-fr-d4af37/25 bg-fr-d4af37/[0.07] p-3">
                      <input
                        type="checkbox"
                        checked={funcionarioEdicaoForm.isPj}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            isPj: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-fr-d4af37"
                      />

                      <span>
                        <span className="block text-sm font-semibold text-fri-f2d675">
                          Funcionário PJ
                        </span>

                        <span className="mt-0.5 block text-xs leading-relaxed text-white/40">
                          Marque esta opção para aplicar a regra PJ da folha. Até R$ 6.500,00 líquidos será tratado como pagamento normal e somente o excedente poderá ir para boleto.
                        </span>
                      </span>
                    </label>

                    <label className="mb-4 flex cursor-pointer items-start gap-3 rounded-xl border border-fr-d4af37/18 bg-fr-d4af37/[0.05] p-3">
                      <input
                        type="checkbox"
                        checked={funcionarioEdicaoForm.cargoConfianca}
                        onChange={(e) =>
                          setFuncionarioEdicaoForm((prev) => ({
                            ...prev,
                            cargoConfianca: e.target.checked,
                          }))
                        }
                        className="mt-0.5 h-4 w-4 accent-fr-d4af37"
                      />
                      <span>
                        <span className="block text-sm font-semibold text-fri-f2d675">
                          Cargo de confiança
                        </span>
                        <span className="mt-0.5 block text-xs leading-5 text-gray-400">
                          Não bate ponto e será excluído automaticamente da conferência do PDF.
                        </span>
                      </span>
                    </label>

                    {funcionarioEdicaoForm.cargoConfianca ? (
                      <div className="rounded-xl border border-emerald-400/15 bg-emerald-400/[0.05] px-4 py-3 text-xs leading-5 text-emerald-200/80">
                        Ponto dispensado. Este funcionário não terá cobrança de entrada, almoço ou saída.
                      </div>
                    ) : (
                    <>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <Label className="text-gray-300">Entrada fixa</Label>
                        <Input
                          type="time"
                          className="mt-1 border-fr-d4af37/20 bg-fr-0b0b0b text-white"
                          value={funcionarioEdicaoForm.horarioEntrada1}
                          onChange={(e) =>
                            setFuncionarioEdicaoForm((prev) => ({
                              ...prev,
                              horarioEntrada1: e.target.value,
                            }))
                          }
                        />
                      </div>

                      <div>
                        <Label className="text-gray-300">Tempo de almoço</Label>
                        <Input
                          type="text"
                          inputMode="numeric"
                          placeholder="horas:minutos, ex.: 0:15 ou 1:30"
                          className="mt-1"
                          value={funcionarioEdicaoForm.duracaoAlmocoMinutos}
                          onChange={(e) =>
                            setFuncionarioEdicaoForm((prev) => ({
                              ...prev,
                              duracaoAlmocoMinutos: e.target.value,
                            }))
                          }
                        />
                        {erroDuracaoAlmoco(funcionarioEdicaoForm.duracaoAlmocoMinutos) && (
                          <p className="mt-1 text-xs text-red-400">
                            {erroDuracaoAlmoco(funcionarioEdicaoForm.duracaoAlmocoMinutos)}
                          </p>
                        )}
                      </div>

                      <div>
                        <Label className="text-gray-300">Saída fixa</Label>
                        <Input
                          type="time"
                          className="mt-1 border-fr-d4af37/20 bg-fr-0b0b0b text-white"
                          value={funcionarioEdicaoForm.horarioSaida2}
                          onChange={(e) =>
                            setFuncionarioEdicaoForm((prev) => ({
                              ...prev,
                              horarioSaida2: e.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <p className="mt-3 text-[11px] leading-4 text-gray-500">
                      Exemplo: 09:00 • almoço 1 hora • 18:00.
                    </p>
                    </>
                    )}
                  </div>

                  {tentouSalvarFuncionarioDetalhe && !funcionarioEdicaoValida && (
                    <div className="rounded-md border border-red-500/30 bg-red-950/20 p-3 text-sm text-red-300">
                      Preencha todos os campos obrigatórios destacados antes de salvar.
                    </div>
                  )}
                </div>
              );
            }

            return (
              <div className="space-y-4">
                <div className="rounded-md border border-fr-d4af37/20 bg-fr-0b0b0b p-4">
                  <p className="text-lg font-bold text-white">
                    {funcionario.nome}
                  </p>
                </div>

                <div
                  className={`rounded-xl border p-4 ${
                    boletoBloqueadoLinha(
                      linhaFolhaDetalhe
                    )
                      ? "border-red-500/35 bg-red-950/25"
                      : "border-fr-d4af37/20 bg-fr-d4af37/[0.04]"
                  }`}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-sm font-bold text-fri-f2d675">
                        Status do pagamento
                      </p>

                      <p className="mt-1 text-xs leading-relaxed text-gray-400">
                        Acerto realizado e Não pagar não entram na exportação dos boletos.
                      </p>
                    </div>

                    <select
                      value={statusBoletoDetalhe}
                      disabled={!linhaFolhaDetalhe}
                      onChange={(e) => {
                        if (
                          !linhaFolhaDetalhe
                        ) {
                          return;
                        }

                        void setStatusBoleto(
                          linhaFolhaDetalhe,
                          e.target.value as StatusBoletoFolha
                        );
                      }}
                      className={`min-w-[180px] cursor-pointer rounded-xl border px-4 py-3 text-sm font-bold outline-none transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        boletoBloqueadoLinha(
                          linhaFolhaDetalhe
                        )
                          ? "border-red-500/40 bg-red-950/50 text-red-300"
                          : "border-fr-d4af37/25 bg-fr-111111 text-fri-f2d675 hover:border-fr-d4af37/55"
                      }`}
                    >
                      <option value="pendente">
                        Pendente
                      </option>

                      <option value="acertado">
                        Acerto realizado
                      </option>

                      <option value="nao_pagar">
                        Não pagar
                      </option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Campo
                    label="Nome completo"
                    valor={textoOuNaoInformado(funcionario.nome)}
                  />

                  <Campo
                    label="CPF"
                    valor={formatarCpf(funcionario.cpf)}
                  />

                  <Campo
                    label="PIX"
                    valor={textoOuNaoInformado(
                      funcionario.pix ||
                        funcionario.chavePix ||
                        funcionario.chave_pix
                    )}
                  />

                  <Campo
                    label="Data de aniversário"
                    valor={formatarDataBR(
                      funcionario.dataNascimento ||
                        funcionario.data_nascimento ||
                        funcionario.nascimento
                    )}
                  />

                  <Campo
                    label="Função"
                    valor={labelFuncaoFuncionario(
                      funcionario.funcao,
                      Number(funcionario.lojaId ?? funcionario.loja_id ?? lojaId)
                    )}
                  />

                  {String(funcionario.funcao || "") === "consultor_vendas" && (
                    <Campo
                      label="Tipo de meta"
                      valor={
                        String(funcionario.tipoMeta || funcionario.tipo_meta || "") ===
                        "meta1"
                          ? "Meta 1"
                          : String(
                              funcionario.tipoMeta || funcionario.tipo_meta || ""
                            ) === "meta2"
                          ? "Meta 2"
                          : "Não informado"
                      }
                    />
                  )}

                  <Campo
                    label="Data de admissão"
                    valor={formatarDataBR(
                      funcionario.dataAdmissao || funcionario.data_admissao
                    )}
                  />
                </div>

                <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.04] p-4">
                  <p className="text-sm font-bold text-fri-f2d675">
                    Jornada de trabalho
                  </p>

                  {Boolean(
                    Number(funcionario.cargoConfianca ?? funcionario.cargo_confianca ?? 0)
                  ) ? (
                    <div className="mt-3 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.05] px-4 py-3 text-sm font-semibold text-emerald-300">
                      Cargo de confiança • não bate ponto
                    </div>
                  ) : (
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Campo
                      label="Entrada fixa"
                      valor={
                        funcionario.horarioEntrada1 ||
                        funcionario.horario_entrada_1 ||
                        "Não cadastrada"
                      }
                    />
                    <Campo
                      label="Tempo de almoço"
                      valor={
                        funcionario.duracaoAlmocoMinutos
                          ? `${Math.floor(Number(funcionario.duracaoAlmocoMinutos) / 60)}h${
                              Number(funcionario.duracaoAlmocoMinutos) % 60
                                ? String(Number(funcionario.duracaoAlmocoMinutos) % 60).padStart(2, "0")
                                : ""
                            }`
                          : "Não cadastrado"
                      }
                    />
                    <Campo
                      label="Saída fixa"
                      valor={
                        funcionario.horarioSaida2 ||
                        funcionario.horario_saida_2 ||
                        "Não cadastrada"
                      }
                    />
                  </div>
                  )}
                </div>
              </div>
            );
          })()}

          <DialogFooter className="gap-2 sm:gap-0">
            {editandoFuncionarioDetalhe ? (
              <>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setEditandoFuncionarioDetalhe(false);
                    setTentouSalvarFuncionarioDetalhe(false);
                  }}
                  disabled={updateFuncionarioDetalheMutation.isPending}
                >
                  Cancelar
                </Button>
                <Button
                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                  onClick={salvarEdicaoFuncionarioDetalhe}
                  disabled={updateFuncionarioDetalheMutation.isPending}
                >
                  {updateFuncionarioDetalheMutation.isPending
                    ? "Salvando..."
                    : "Salvar alterações"}
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                  onClick={abrirEdicaoFuncionarioDetalhe}
                >
                  Editar
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setFuncionarioDetalheId(null)}
                >
                  Fechar
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reabrirMesOpen} onOpenChange={setReabrirMesOpen}>
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-md">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">Reabrir competência</DialogTitle>
            <DialogDescription className="text-gray-400">
              Informe a senha do seu usuário. Somente administrador ou gestor pode reabrir um mês fechado.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="rounded-md border border-red-500/20 bg-red-950/20 p-3 text-sm text-gray-300">
              Você está reabrindo <strong>{String(mes).padStart(2, "0")}/{ano}</strong> de <strong>{LOJAS.find((loja) => loja.id === lojaId)?.nome}</strong>.
            </div>

            <div>
              <Label className="text-gray-300">Senha</Label>
              <Input
                type="password"
                autoComplete="current-password"
                value={senhaReabertura}
                onChange={(e) => setSenhaReabertura(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void confirmarReaberturaMes();
                }}
                className="mt-2 bg-fr-111111 border-fr-d4af37/20 text-white"
                placeholder="Digite sua senha"
              />
            </div>

            {erroFechamento && (
              <div className="rounded-md border border-red-500/30 bg-red-950/30 p-3 text-sm text-red-300">
                {erroFechamento}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              disabled={reabrirMesMutation.isPending}
              onClick={() => {
                setReabrirMesOpen(false);
                setSenhaReabertura("");
                setErroFechamento("");
              }}
            >
              Cancelar
            </Button>
            <Button
              className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
              disabled={reabrirMesMutation.isPending || !senhaReabertura.trim()}
              onClick={confirmarReaberturaMes}
            >
              {reabrirMesMutation.isPending ? "Validando..." : "Reabrir mês"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bloqueioAvisoOpen} onOpenChange={setBloqueioAvisoOpen}>
        <DialogContent className="bg-gray-950 border-red-500/30 text-white max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-300">🔒 Mês fechado</DialogTitle>
            <DialogDescription className="text-gray-400">
              Esta competência está protegida contra alterações.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-md border border-red-500/20 bg-red-950/20 p-4 text-sm text-gray-300">
            Para modificar qualquer valor de {String(mes).padStart(2, "0")}/{ano}, um administrador ou gestor precisa usar <strong>Reabrir mês</strong> e confirmar a própria senha.
          </div>
          <DialogFooter>
            <Button className="bg-fr-d4af37 text-black" onClick={() => setBloqueioAvisoOpen(false)}>
              Entendi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* FOLHA_PJ_1PCT_V1 */}
      <Dialog
        open={umPorcentoEditor.open}
        onOpenChange={(open) =>
          setUmPorcentoEditor(
            (prev) => ({
              ...prev,
              open,
            })
          )
        }
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">
              1% informativo
            </DialogTitle>

            <DialogDescription className="text-gray-400">
              {umPorcentoEditor.funcionarioNome}
              {" • "}
              informe a liquidez correspondente somente a esta competência.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label className="text-gray-300">
                Liquidez do mês
              </Label>

              <Input
                type="text"
                inputMode="decimal"
                placeholder="Ex.: 100.000,00"
                value={
                  umPorcentoEditor.liquidezBase
                }
                onChange={(e) =>
                  setUmPorcentoEditor(
                    (prev) => ({
                      ...prev,
                      liquidezBase:
                        e.target.value,
                    })
                  )
                }
              />
            </div>

            <div className="rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.055] p-4">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-white/40">
                Resultado de 1%
              </p>

              <p className="mt-1 text-2xl font-bold text-fri-f2d675">
                R$ {money(
                  Math.max(
                    0,
                    parseValorBR(
                      umPorcentoEditor.liquidezBase
                    )
                  ) * 0.01
                )}
              </p>

              <p className="mt-2 text-xs leading-relaxed text-white/35">
                Para as demais funções, este valor é somente informativo.
                Para Alinhador, o 1% é abatido do boleto,
                pois este valor já é pago dentro do Holerite.
              </p>
            </div>
          </div>

          {/* FOLHA_1PCT_IMPORT_XLSX_V1 */}
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4">
            <div className="mb-3">
              <p className="text-sm font-semibold text-white">
                Importar relatório mensal
              </p>

              <p className="mt-1 text-xs leading-relaxed text-white/40">
                Selecione o relatório Metas por Colaborador em Excel.
                O sistema usará LIQ. S/ PNEUS em Venda e Mecânica.
                No bloco Alinhamento, onde essa coluna não existe,
                será usada a coluna LIQUIDEZ.
              </p>
            </div>

            <Input
              type="file"
              accept=".xlsx,.xls"
              disabled={
                umPorcentoImportacao.carregando ||
                saveUmPorcentoMutation.isPending
              }
              onChange={async (event) => {
                const file =
                  event.currentTarget.files?.[0];

                event.currentTarget.value = "";

                if (!file) {
                  return;
                }

                await importarRelatorioUmPctV1(
                  file
                );
              }}
              className="cursor-pointer"
            />

            {umPorcentoImportacao.carregando && (
              <p className="mt-3 text-xs font-medium text-fri-f2d675">
                Lendo o relatório e atualizando os funcionários...
              </p>
            )}

            {umPorcentoImportacao.mensagem && (
              <div className="mt-3 rounded-lg border border-emerald-400/15 bg-emerald-400/[0.06] p-3 text-xs leading-relaxed text-emerald-300">
                {umPorcentoImportacao.mensagem}
              </div>
            )}

            {umPorcentoImportacao.erro && (
              <div className="mt-3 rounded-lg border border-red-400/20 bg-red-400/[0.06] p-3 text-xs leading-relaxed text-red-300">
                {umPorcentoImportacao.erro}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() =>
                setUmPorcentoEditor({
                  open: false,
                  funcionarioId: null,
                  funcionarioNome: "",
                  liquidezBase: "",
                })
              }
            >
              Cancelar
            </Button>

            <Button
              className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
              onClick={
                saveUmPorcentoEditor
              }
              disabled={
                saveUmPorcentoMutation.isPending
              }
            >
              {saveUmPorcentoMutation.isPending
                ? "Salvando..."
                : "Salvar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={cellEditor.open}
        onOpenChange={(open) => setCellEditor((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl">
  <DialogHeader>
    <DialogTitle className="text-fri-d4af37">
      {cellEditor.label}
    </DialogTitle>

    <DialogDescription className="text-gray-400 text-xs">
      <>
        {(() => {
  const linha = linhas.find(
    (l) => l.funcionarioId === cellEditor.funcionarioId
  ) as any;

  const campo = cellEditor.campo;

  const por =
    campo === "sem1" ? linha?.ultimaAlteracaoPor1 :
    campo === "sem2" ? linha?.ultimaAlteracaoPor2 :
    campo === "sem3" ? linha?.ultimaAlteracaoPor3 :
    campo === "sem4" ? linha?.ultimaAlteracaoPor4 :
    linha?.ultimaAlteracaoPor;

  const em =
    campo === "sem1" ? linha?.ultimaAlteracaoEm1 :
    campo === "sem2" ? linha?.ultimaAlteracaoEm2 :
    campo === "sem3" ? linha?.ultimaAlteracaoEm3 :
    campo === "sem4" ? linha?.ultimaAlteracaoEm4 :
    linha?.ultimaAlteracaoEm;

  return (
    <>
      Última alteração: {por || "Sistema"} •{" "}
      {em
        ? new Date(em).toLocaleString("pt-BR")
        : "Sem alterações"}
    </>
  );
})()}
      </>
    </DialogDescription>
  </DialogHeader>
          <div className="space-y-2">
            <Label className="text-gray-300">
              {cellEditor.mode === "money" ? "Valor em R$" : "Quantidade"}
            </Label>
            <Input
             type="text"
             inputMode={cellEditor.mode === "money" ? "decimal" : "numeric"}
             value={cellEditor.value}
            onChange={(e) =>
           setCellEditor((prev) => ({ ...prev, value: e.target.value }))
          }
          />
          </div>

          <DialogFooter>
            <Button
  variant="ghost"
  onClick={() =>
    setCellEditor({
      open: false,
      funcionarioId: null,
      campo: null,
      label: "",
      mode: "money",
      value: "",
    })
  }
>
  Cancelar
</Button>

<Button
  className="bg-red-600 text-white hover:bg-red-500"
  onClick={clearCellEditor}
>
  Limpar
</Button>

<Button
  className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
  onClick={saveCellEditor}
>
  Salvar
</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={premioEditor.open}
        onOpenChange={(open) => setPremioEditor((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">Premiação</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            {(
  premioAutomaticoAtual.detalhes.length > 0 ||
  linhaPremioAtual?.funcao === "consultor_vendas" ||
  linhaPremioAtual?.funcao === "supervisor"
) && (
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
                <p className="mb-3 text-sm font-semibold text-fri-d4af37">
                  Discriminação automática
                </p>

                {premioAutomaticoAtual.detalhes.length === 0 ? (
                  <p className="text-sm text-gray-400">
                    Nenhuma premiação automática.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {premioAutomaticoAtual.detalhes.map(
                     (item: { descricao: string; valor: number }, index: number) => (
                      <div
                        key={`${item.descricao}-${index}`}
                        className="flex items-center justify-between text-sm"
                      >
                        <span className="text-gray-300">{item.descricao}</span>
                        <span className="text-yellow-300">
                          R$ {money(item.valor)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {linhaPremioAtual?.funcao === "supervisor" && (() => {
  const resumoSupervisor = resumoSupervisorQuery.data;

    const premioJoinville = Number(resumoSupervisor?.joinville || 0);
    const premioBlumenau = Number(resumoSupervisor?.blumenau || 0);
    const premioSaoJose = Number(resumoSupervisor?.saoJose || 0);
    const premioFlorianopolis = Number(resumoSupervisor?.florianopolis || 0);
    const total =
    premioJoinville +
    premioBlumenau +
    premioSaoJose +
    premioFlorianopolis;

  return (
  <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-2 text-sm">
    <p className="font-semibold text-fri-d4af37">
      Resumo automático do supervisor
    </p>

    <div className="flex items-center justify-between">
      <span className="text-gray-300">Joinville</span>
      <span className="text-yellow-300">
        R$ {money(premioJoinville)}
      </span>
    </div>

    <div className="flex items-center justify-between">
      <span className="text-gray-300">Blumenau</span>
      <span className="text-yellow-300">
        R$ {money(premioBlumenau)}
      </span>
    </div>

    <div className="flex items-center justify-between">
      <span className="text-gray-300">São José</span>
      <span className="text-yellow-300">
        R$ {money(premioSaoJose)}
      </span>
    </div>

    <div className="flex items-center justify-between">
      <span className="text-gray-300">Florianópolis</span>
      <span className="text-yellow-300">
        R$ {money(premioFlorianopolis)}
      </span>
    </div>

    <div className="flex items-center justify-between border-t border-fr-d4af37/15 pt-2">
      <span className="text-gray-300 font-semibold">Total</span>
      <span className="text-yellow-300 font-bold">
        R$ {money(total)}
      </span>
    </div>
  </div>
);
})()}

            <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
              <p className="mb-3 text-sm font-semibold text-fri-d4af37">
                Discriminação manual
              </p>

              {!linhaPremioAtual?.premiacoesManuais ||
              linhaPremioAtual.premiacoesManuais.length === 0 ? (
                <p className="text-sm text-gray-400">Nenhuma premiação manual.</p>
              ) : (
                <div className="space-y-2">
                  {linhaPremioAtual.premiacoesManuais.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-4 rounded-md border border-fr-d4af37/10 p-2"
                    >
                      <div className="text-sm text-gray-300">
  <div>{item.descricao}</div>

  <div className="text-xs text-gray-500">
    Última alteração:
    {" "}
    {(item as any).ultimaAlteracaoPor || "Sistema"}
    {" • "}
    {(item as any).ultimaAlteracaoEm
      ? new Date(
          (item as any).ultimaAlteracaoEm
        ).toLocaleString("pt-BR")
      : "Sem alterações"}
  </div>
</div>
                      <div className="flex items-center gap-3">
                        <span className="text-yellow-300">
                          R$ {money(item.valor)}
                        </span>
                        <Button
                          className="bg-red-600 hover:bg-red-500 text-white"
                          size="sm"
                          onClick={() => removePremiacaoManual(item.id)}
                        >
                          Excluir
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-3">
              <p className="text-sm font-semibold text-fri-d4af37">
                Adicionar premiação manual
              </p>

              <div className="space-y-2">
                <Label className="text-gray-300">Descrição</Label>
                <Input
                  value={premioEditor.descricao}
                  onChange={(e) =>
                    setPremioEditor((prev) => ({
                      ...prev,
                      descricao: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                  placeholder="Ex.: bônus campanha"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-gray-300">Valor</Label>
                <Input
                  type="text"
                  value={premioEditor.valor}
                  onChange={(e) =>
                    setPremioEditor((prev) => ({
                      ...prev,
                      valor: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                />
              </div>

              <Button
                className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                onClick={addPremiacaoManual}
              >
                Adicionar
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() =>
                setPremioEditor({
                  open: false,
                  funcionarioId: null,
                  descricao: "",
                  valor: "",
                })
              }
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={conferenciaVale.open} onOpenChange={(open)=>setConferenciaVale((prev)=>({...prev,open}))}>
        <DialogContent className="w-[96vw] max-w-[96vw] sm:max-w-[96vw] border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-h-[94vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">Conferência de Vales — {LOJAS.find((l)=>l.id===lojaId)?.nome || `Loja ${lojaId}`} — {String(mes).padStart(2,"0")}/{ano}</DialogTitle>
            <DialogDescription className="text-gray-400">Importe o .zip ou _chat.txt do grupo financeiro da cidade. Confira os encontrados, lance o que estiver faltando e trate as divergências antes de finalizar.</DialogDescription>
          </DialogHeader>

          <div className="rounded-xl border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-3">
            <Label className="text-gray-300">Conversa exportada do WhatsApp</Label>
            <Input type="file" accept=".zip,.txt,application/zip,text/plain" className="bg-fr-111111 border-fr-d4af37/20 text-white file:text-fri-f2d675" onChange={(e)=>{const file=e.target.files?.[0]||null; void importarArquivoConferenciaVale(file); e.currentTarget.value="";}} />
            <div className="flex flex-wrap items-center gap-3 text-xs text-gray-500">
              <span>Aceita .zip direto do WhatsApp ou _chat.txt.</span>
              {conferenciaVale.arquivoNome && <span>Arquivo: <b className="text-gray-300">{conferenciaVale.arquivoNome}</b></span>}
              {conferenciaVale.arquivoNome && <Button size="sm" variant="outline" className="h-7 border-red-500/25 bg-transparent text-red-300" onClick={()=>setConferenciaVale({...conferenciaValeInicial(),open:true})}>Limpar</Button>}
            </div>
          </div>

          {conferenciaVale.carregando && <div className="rounded-xl border border-white/10 bg-fr-0d0d0d p-6 text-center text-gray-400">Lendo a conversa e conferindo os vales...</div>}
          {conferenciaVale.aviso && <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.06] p-4 text-sm text-amber-200">{conferenciaVale.aviso}</div>}
          {conferenciaVale.erro && <div className="rounded-xl border border-red-500/25 bg-red-500/[0.06] p-4 text-sm text-red-300">{conferenciaVale.erro}</div>}

          {conferenciaVale.itens.length>0 && (()=>{
            const encontrados=conferenciaVale.itens.filter((i)=>i.status==="encontrado").length;
            const naoLancados=conferenciaVale.itens.filter((i)=>i.status==="nao_lancado").length;
            const divergentes=conferenciaVale.itens.filter((i)=>i.status==="divergente").length;
            const naoIdentificados=conferenciaVale.itens.filter((i)=>i.status==="nao_identificado").length;
            const validados=conferenciaVale.itens.filter((i)=>i.validacao==="validado"||i.validacao==="aceito_divergente").length;
            const ignorados=conferenciaVale.itens.filter((i)=>i.validacao==="ignorado").length;
            const encontradosPendentes=conferenciaVale.itens.filter((i)=>i.status==="encontrado"&&i.validacao==="pendente").length;
            return <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm text-gray-400">
                  Valide os lançamentos corretos. Divergências só entram como validadas depois de ajustar ou clicar em <b className="text-gray-200">OK assim</b>.
                </div>
                <Button
                  className="bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
                  disabled={encontradosPendentes===0}
                  onClick={validarTodosConferenciaVale}
                >
                  Validar todos {encontradosPendentes>0?`(${encontradosPendentes})`:""}
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
                <div className="rounded-xl border border-white/10 bg-fr-0d0d0d p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Vales no mês</p><p className="mt-1 text-2xl font-black text-white">{conferenciaVale.itens.length}</p></div>
                <div className="rounded-xl border border-emerald-500/15 bg-emerald-500/[0.04] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Encontrados</p><p className="mt-1 text-2xl font-black text-emerald-400">{encontrados}</p></div>
                <div className="rounded-xl border border-red-500/15 bg-red-500/[0.04] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Não lançados</p><p className="mt-1 text-2xl font-black text-red-400">{naoLancados}</p></div>
                <div className="rounded-xl border border-amber-500/15 bg-amber-500/[0.04] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Divergentes</p><p className="mt-1 text-2xl font-black text-amber-300">{divergentes}</p></div>
                <div className="rounded-xl border border-orange-500/15 bg-orange-500/[0.04] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Não identificados</p><p className="mt-1 text-2xl font-black text-orange-300">{naoIdentificados}</p></div>
                <div className="rounded-xl border border-sky-500/15 bg-sky-500/[0.04] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Validados</p><p className="mt-1 text-2xl font-black text-sky-300">{validados}</p></div>
                <div className="rounded-xl border border-gray-500/15 bg-white/[0.02] p-4"><p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Ignorados</p><p className="mt-1 text-2xl font-black text-gray-300">{ignorados}</p></div>
              </div>

              {conferenciaVale.totalForaCompetencia>0 && <p className="text-xs text-gray-500">{conferenciaVale.totalForaCompetencia} ocorrência(s) de VALE são de outras competências e foram ignoradas nesta conferência.</p>}

              <div className="overflow-x-auto rounded-xl border border-fr-d4af37/15">
                <table className="w-full min-w-[1450px] text-sm">
                  <thead className="sticky top-0 z-10 bg-fr-0d0d0d text-left text-[10px] font-bold uppercase tracking-[0.08em] text-fri-d4af37"><tr><th className="p-3">Data</th><th className="p-3">Funcionário WhatsApp</th><th className="p-3">Funcionário sistema</th><th className="p-3 text-right">Valor WhatsApp</th><th className="p-3">Motivo</th><th className="p-3">Valor no sistema</th><th className="p-3 text-center">Situação</th><th className="p-3 text-right">Ação</th></tr></thead>
                  <tbody>{conferenciaVale.itens.map((item)=>{
                    const validado=item.validacao==="validado";
                    const aceitoDivergente=item.validacao==="aceito_divergente";
                    const ignorado=item.validacao==="ignorado";
                    const badge = ignorado
                      ? "Ignorado"
                      : validado
                        ? "Validado"
                        : aceitoDivergente
                          ? "OK c/ divergência"
                          : item.status==="encontrado"
                            ? "Encontrado"
                            : item.status==="nao_lancado"
                              ? "Não lançado"
                              : item.status==="divergente"
                                ? "Valor divergente"
                                : "Não identificado";
                    const badgeClass = ignorado
                      ? "border-gray-500/30 bg-white/[0.04] text-gray-300"
                      : validado
                        ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
                        : aceitoDivergente
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                          : item.status==="encontrado"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                            : item.status==="nao_lancado"
                              ? "border-red-500/30 bg-red-500/10 text-red-300"
                              : item.status==="divergente"
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
                                : "border-orange-500/30 bg-orange-500/10 text-orange-300";

                    return <tr key={item.id} className={`border-t border-white/[0.06] align-top ${validado||aceitoDivergente?"bg-emerald-500/[0.025]":ignorado?"opacity-60":""}`}>
                      <td className="p-3 whitespace-nowrap text-gray-300">{formatarDataBR(item.dataVale)}</td>
                      <td className="p-3"><div className="font-semibold text-white">{item.funcionarioWhatsapp||"Não identificado"}</div>{item.funcaoWhatsapp&&<div className="mt-1 text-[10px] text-gray-500">{item.funcaoWhatsapp}</div>}</td>
                      <td className="p-3 text-gray-300">{item.funcionarioSistema||"—"}</td>
                      <td className="p-3 text-right whitespace-nowrap"><div className="font-black text-fri-f2d675">R$ {money(Number(item.valorConferencia||0))}</div>{item.parcelas>1&&<div className="mt-1 text-[10px] text-gray-500">Total R$ {money(Number(item.valorTotal||0))} • {item.parcelas}x</div>}</td>
                      <td className="p-3 max-w-[420px] text-gray-300"><div className="line-clamp-4">{item.motivo||"Sem motivo informado"}</div><div className="mt-1 text-[10px] text-gray-600">{item.remetente} • {item.hora}</div></td>
                      <td className="p-3 text-gray-300">{item.valoresSistema.length?item.valoresSistema.slice(0,6).map((v,idx)=><div key={`${item.id}-${idx}`} className="whitespace-nowrap">R$ {money(v)}</div>):"—"}</td>
                      <td className="p-3 text-center"><span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-bold ${badgeClass}`}>{badge}</span></td>
                      <td className="p-3">
                        <div className="flex min-w-[230px] flex-wrap justify-end gap-2">
                          {item.validacao!=="pendente" ? (
                            <Button size="sm" variant="outline" className="border-white/15 bg-transparent text-gray-300 hover:bg-white/5" onClick={()=>validarItemConferenciaVale(item.id,"pendente")}>Desfazer</Button>
                          ) : item.status==="encontrado" ? (
                            <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-500" onClick={()=>validarItemConferenciaVale(item.id,"validado")}>Validar</Button>
                          ) : item.status==="nao_lancado" ? (
                            <>
                              <Button size="sm" className="bg-fr-d4af37 text-black hover:bg-fr-e6c760" onClick={()=>abrirValePelaConferencia(item)}>Lançar vale</Button>
                              <Button size="sm" variant="outline" className="border-gray-500/30 bg-transparent text-gray-300" onClick={()=>validarItemConferenciaVale(item.id,"ignorado")}>Ignorar</Button>
                            </>
                          ) : item.status==="divergente" ? (
                            <>
                              <Button size="sm" className="bg-fr-d4af37 text-black hover:bg-fr-e6c760" onClick={()=>abrirValePelaConferencia(item)}>Ajustar</Button>
                              <Button size="sm" variant="outline" className="border-amber-500/30 bg-amber-500/[0.05] text-amber-200 hover:bg-amber-500/10" onClick={()=>validarItemConferenciaVale(item.id,"aceito_divergente")}>OK assim</Button>
                            </>
                          ) : (
                            <>
                              <Button
                                size="sm"
                                className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                                onClick={() => abrirIdentificacaoValeConferencia(item)}
                              >
                                Identificar
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-gray-500/30 bg-transparent text-gray-300"
                                onClick={() => validarItemConferenciaVale(item.id, "ignorado")}
                              >
                                Ignorar
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </>;
          })()}
          <DialogFooter><Button variant="ghost" onClick={()=>setConferenciaVale((prev)=>({...prev,open:false}))}>Fechar</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={identificacaoValeConferencia.open}
        onOpenChange={(open) =>
          setIdentificacaoValeConferencia((prev) => ({ ...prev, open }))
        }
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              Identificar funcionário do vale
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              Escolha quem é o funcionário citado no WhatsApp. Identificar não lança nada automaticamente: primeiro o sistema confere se o vale já existe para esse funcionário.
            </DialogDescription>
          </DialogHeader>

          {(() => {
            const item = conferenciaVale.itens.find(
              (atual) => atual.id === identificacaoValeConferencia.itemId
            );
            const candidatos = [...linhas]
              .sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"))
              .slice(0, 100);
            const linhaSelecionada = linhas.find(
              (linha) =>
                Number(linha.funcionarioId) ===
                Number(identificacaoValeConferencia.funcionarioId)
            );
            const previa =
              item && linhaSelecionada
                ? classificarValeConferencia(item, {
                    linhaForcada: linhaSelecionada,
                    forcarPendente: true,
                  })
                : null;

            const previaLabel =
              previa?.status === "encontrado"
                ? "Vale já encontrado no sistema"
                : previa?.status === "nao_lancado"
                  ? "Vale ainda não lançado"
                  : previa?.status === "divergente"
                    ? "Existe valor divergente"
                    : "Selecione o funcionário";

            return (
              <div className="space-y-4">
                {item && (
                  <div className="grid gap-3 rounded-xl border border-fr-d4af37/15 bg-fr-0d0d0d p-4 sm:grid-cols-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">WhatsApp</p>
                      <p className="mt-1 font-semibold text-white">{item.funcionarioWhatsapp || "Não identificado"}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Valor</p>
                      <p className="mt-1 font-black text-fri-f2d675">R$ {money(item.valorConferencia)}</p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Data</p>
                      <p className="mt-1 font-semibold text-white">{formatarDataBR(item.dataVale)}</p>
                    </div>
                    <div className="sm:col-span-3">
                      <p className="text-[10px] uppercase tracking-[0.12em] text-gray-500">Motivo</p>
                      <p className="mt-1 text-sm text-gray-300">{item.motivo || "Sem motivo informado"}</p>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <Label className="text-gray-300">Buscar funcionário</Label>
                  <Select
                    value={identificacaoValeConferencia.funcionarioId || undefined}
                    onValueChange={(value) => {
                      const selecionado = linhas.find(
                        (linha) => String(linha.funcionarioId) === String(value)
                      );

                      setIdentificacaoValeConferencia((prev) => ({
                        ...prev,
                        funcionarioId: String(value),
                        busca: String(selecionado?.nome || ""),
                      }));
                    }}
                  >
                    <SelectTrigger className="w-full bg-fr-111111 border-fr-d4af37/20 text-white">
                      <SelectValue placeholder="Clique para selecionar o funcionário" />
                    </SelectTrigger>
                    <SelectContent className="max-h-[280px] border-fr-d4af37/25 bg-fr-0d0d0d text-white">
                      {candidatos.map((linha) => (
                        <SelectItem
                          key={linha.funcionarioId}
                          value={String(linha.funcionarioId)}
                          className="cursor-pointer focus:bg-fr-d4af37/10 focus:text-white"
                        >
                          <span className="font-semibold">{linha.nome}</span>
                          <span className="ml-2 text-xs text-gray-500">
                            • {labelFuncaoFuncionario(String(linha.funcao || ""), lojaId)}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="rounded-xl border border-white/10 bg-black/20 p-3 text-sm">
                  <span className="text-gray-500">Após identificar: </span>
                  <span className={
                    previa?.status === "encontrado"
                      ? "font-semibold text-emerald-400"
                      : previa?.status === "nao_lancado"
                        ? "font-semibold text-red-300"
                        : previa?.status === "divergente"
                          ? "font-semibold text-amber-300"
                          : "text-gray-400"
                  }>
                    {previaLabel}
                  </span>
                </div>

                <DialogFooter className="gap-2 sm:gap-2">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setIdentificacaoValeConferencia({
                        open: false,
                        itemId: null,
                        funcionarioId: "",
                        busca: "",
                      });
                    }}
                  >
                    Cancelar
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!linhaSelecionada}
                    className="border-fr-d4af37/30 bg-transparent text-fri-f2d675"
                    onClick={() => aplicarIdentificacaoValeConferencia(false)}
                  >
                    Identificar
                  </Button>
                  {previa?.status === "nao_lancado" && (
                    <Button
                      disabled={!linhaSelecionada}
                      className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                      onClick={() => aplicarIdentificacaoValeConferencia(true)}
                    >
                      Identificar e lançar vale
                    </Button>
                  )}
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={repasseFranklynOpen} onOpenChange={setRepasseFranklynOpen}>
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-w-6xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-fri-f2d675">
              Repasses ao Franklyn — {String(mes).padStart(2, "0")}/{ano}
            </DialogTitle>
            <DialogDescription className="text-gray-400">
              Mostra todos os vales marcados para repasse ao Franklyn, em todas as lojas. Em vale parcelado, cada mês exibe somente a parcela daquele mês.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
              <p className="text-xs uppercase tracking-[0.12em] text-gray-500">Pendentes</p>
              <p className="mt-1 text-2xl font-black text-fri-f2d675">
                R$ {money(totalRepasseFranklynPendente)}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-fr-0d0d0d p-4">
              <p className="text-xs uppercase tracking-[0.12em] text-gray-500">Quantidade</p>
              <p className="mt-1 text-2xl font-black text-white">
                {repassesFranklyn.length}
              </p>
            </div>
            <div className="rounded-xl border border-emerald-500/15 bg-emerald-500/[0.04] p-4">
              <p className="text-xs uppercase tracking-[0.12em] text-gray-500">Pagos</p>
              <p className="mt-1 text-2xl font-black text-emerald-400">
                {repassesFranklyn.filter((item) => item.repasseStatus === "pago").length}
              </p>
            </div>
          </div>

          {repassesFranklynQuery.isLoading ? (
            <div className="rounded-xl border border-white/10 bg-fr-0d0d0d p-6 text-center text-gray-400">
              Carregando repasses...
            </div>
          ) : repassesFranklyn.length === 0 ? (
            <div className="rounded-xl border border-white/10 bg-fr-0d0d0d p-6 text-center text-gray-400">
              Nenhum vale marcado para repasse ao Franklyn nesta competência.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-fr-d4af37/15">
              <table className="w-full min-w-[980px] text-sm">
                <thead className="bg-fr-0d0d0d text-left text-[11px] font-bold uppercase tracking-[0.08em] text-fri-d4af37">
                  <tr>
                    <th className="p-3">Funcionário</th>
                    <th className="p-3">Loja</th>
                    <th className="p-3">Data do vale</th>
                    <th className="p-3">Vale / descrição</th>
                    <th className="p-3 text-center">Parcela</th>
                    <th className="p-3 text-right">Valor</th>
                    <th className="p-3 text-center">Situação</th>
                    <th className="p-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody>
                  {repassesFranklyn.map((item) => {
                    const pago = String(item.repasseStatus || "pendente") === "pago";
                    return (
                      <tr key={item.id} className="border-t border-white/[0.06]">
                        <td className="p-3 font-semibold text-white">{item.funcionarioNome}</td>
                        <td className="p-3 text-gray-300">{item.lojaNome || `Loja ${item.lojaId}`}</td>
                        <td className="p-3 text-gray-300">{formatarDataBR(item.dataVale)}</td>
                        <td className="p-3 text-gray-300">{item.descricao}</td>
                        <td className="p-3 text-center text-gray-300">
                          {item.parcelaAtual}/{item.totalParcelas}
                        </td>
                        <td className="p-3 text-right font-black text-fri-f2d675">
                          R$ {money(Number(item.valor || 0))}
                        </td>
                        <td className="p-3 text-center">
                          <span
                            className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-bold ${
                              pago
                                ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
                                : "border-amber-500/25 bg-amber-500/10 text-amber-300"
                            }`}
                          >
                            {pago ? "Pago" : "Pendente"}
                          </span>
                          {pago && item.repassePagoEm && (
                            <div className="mt-1 text-[10px] text-gray-500">
                              {new Date(item.repassePagoEm).toLocaleString("pt-BR")}
                            </div>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <Button
                            size="sm"
                            variant={pago ? "outline" : "default"}
                            disabled={setRepasseFranklynPagoMutation.isPending}
                            className={
                              pago
                                ? "border-white/15 bg-transparent text-gray-300 hover:bg-white/5"
                                : "bg-fr-d4af37 font-bold text-black hover:bg-fr-e6c760"
                            }
                            onClick={() => alterarStatusRepasseFranklyn(Number(item.id), !pago)}
                          >
                            {pago ? "Desfazer pago" : "Marcar pago"}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setRepasseFranklynOpen(false)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={valeEditor.open}
        onOpenChange={(open) => {
          if (open) {
            setValeEditor((prev) => ({ ...prev, open: true }));
          } else {
            fecharValeEditor();
          }
        }}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">Vale</DialogTitle>
  {(linhaValeAtual?.vales?.[0] as any)?.ultimaAlteracaoPor || "Sistema"}{" "}
  •{" "}
  {(linhaValeAtual?.vales?.[0] as any)?.ultimaAlteracaoEm
    ? new Date(
        (linhaValeAtual?.vales?.[0] as any)?.ultimaAlteracaoEm
      ).toLocaleString("pt-BR")
    : "Sem alterações"}
          </DialogHeader>

          <div className="space-y-4">
            <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 max-h-[300px] overflow-y-auto">
              <p className="mb-3 text-sm font-semibold text-fri-d4af37">
                Vales do mês atual
              </p>

              {!linhaValeAtual?.vales || linhaValeAtual.vales.length === 0 ? (
                <p className="text-sm text-gray-400">Nenhum vale cadastrado.</p>
              ) : (
                <div className="space-y-2">
                  {linhaValeAtual.vales.map((vale) => (
                    <div
                      key={vale.id}
                      className="flex items-center justify-between gap-4 rounded-md border border-fr-d4af37/10 p-2"
                    >
                      <div className="text-sm text-gray-300">
  <div>{vale.descricao}</div>

  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
    {(vale as any).dataVale && (
      <span className="text-gray-400">{formatarDataBR((vale as any).dataVale)}</span>
    )}
    {(vale as any).repasseBeneficiario === "Franklyn" && (
      <span
        className={`rounded-full border px-2 py-0.5 font-bold ${
          (vale as any).repasseStatus === "pago"
            ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400"
            : "border-amber-500/25 bg-amber-500/10 text-amber-300"
        }`}
      >
        Franklyn • {(vale as any).repasseStatus === "pago" ? "Pago" : "Pendente"}
      </span>
    )}
  </div>

  <div className="text-xs text-gray-500">
    Última alteração:
    {" "}
    {(vale as any).ultimaAlteracaoPor || "Sistema"}
    {" • "}
    {(vale as any).ultimaAlteracaoEm
      ? new Date(
          (vale as any).ultimaAlteracaoEm
        ).toLocaleString("pt-BR")
      : "Sem alterações"}
  </div>

  <div className="text-xs text-gray-500">
    Parcela {vale.parcelaAtual}/{vale.totalParcelas}
  </div>
</div>

                      <div className="flex items-center gap-3">
                        <span className="text-yellow-300">
                          R$ {money(vale.valor)}
                        </span>
                        <Button
                          className="bg-red-600 hover:bg-red-500 text-white"
                          size="sm"
                          onClick={() => removeVale(vale)}
                        >
                          Excluir
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-3">
              <p className="text-sm font-semibold text-fri-d4af37">Adicionar vale</p>

              <div className="space-y-2">
                <Label className="text-gray-300">Data do vale</Label>
                <Input
                  type="date"
                  value={valeEditor.dataVale}
                  onChange={(e) =>
                    setValeEditor((prev) => ({
                      ...prev,
                      dataVale: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-gray-300">Descrição</Label>
                <Input
                  value={valeEditor.descricao}
                  onChange={(e) =>
                    setValeEditor((prev) => ({
                      ...prev,
                      descricao: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                  placeholder="Ex.: vale mercado"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-gray-300">Valor total</Label>
                <Input
                  type="text"
                  value={valeEditor.valor}
                  onChange={(e) =>
                    setValeEditor((prev) => ({
                      ...prev,
                      valor: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-gray-300">Parcelas</Label>
                <Input
                  type="number"
                  min="1"
                  step="1"
                  value={valeEditor.parcelas}
                  onChange={(e) =>
                    setValeEditor((prev) => ({
                      ...prev,
                      parcelas: e.target.value,
                    }))
                  }
                  className="bg-fr-111111 border-fr-d4af37/20 text-white"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-fr-d4af37/15 bg-black/20 p-3 transition hover:border-fr-d4af37/30">
                <input
                  type="checkbox"
                  checked={valeEditor.repasseFranklyn}
                  onChange={(e) =>
                    setValeEditor((prev) => ({
                      ...prev,
                      repasseFranklyn: e.target.checked,
                    }))
                  }
                  className="mt-1 h-4 w-4 accent-fr-d4af37"
                />
                <div>
                  <div className="font-bold text-fri-f2d675">Repasse ao Franklyn</div>
                  <div className="mt-0.5 text-xs leading-relaxed text-gray-400">
                    Se marcado, o repasse acompanha as parcelas do funcionário. Ex.: R$ 1.200 em 3x gera R$ 400 de repasse em cada mês.
                  </div>
                </div>
              </label>

              <Button
                className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                onClick={addVale}
              >
                Adicionar
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={fecharValeEditor}
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={obsEditor.open}
        onOpenChange={(open) => setObsEditor((prev) => ({ ...prev, open }))}
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">Observações</DialogTitle>
            <DialogDescription className="text-gray-400">
              Adicione observações e exclua a que desejar.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex gap-2">
              <Input
                value={obsEditor.novaObs}
                onChange={(e) =>
                  setObsEditor((prev) => ({ ...prev, novaObs: e.target.value }))
                }
                className="bg-fr-111111 border-fr-d4af37/20 text-white"
                placeholder="Digite a observação"
              />
              <Button
                className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
                onClick={addObservacao}
              >
                Adicionar
              </Button>
            </div>

            <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4">
              <p className="mb-3 text-sm font-semibold text-fri-d4af37">
                Observações cadastradas
              </p>

              {observacoesPublicasLinha(linhaObsAtual).length === 0 ? (
                <p className="text-sm text-gray-400">
                  Nenhuma observação cadastrada.
                </p>
              ) : (
                <div className="space-y-2">
                  {observacoesPublicasLinha(linhaObsAtual).map((obs, index) => (
                    <div
                      key={`${obs}-${index}`}
                      className="flex items-center justify-between gap-4 rounded-md border border-fr-d4af37/10 p-2"
                    >
                      <span className="text-sm text-gray-300">{obs}</span>
                      <Button
                        className="bg-red-600 hover:bg-red-500 text-white"
                        size="sm"
                        onClick={() => removeObservacao(index)}
                      >
                        Excluir
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() =>
                setObsEditor({
                  open: false,
                  funcionarioId: null,
                  novaObs: "",
                })
              }
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={negativoEditor.open}
        onOpenChange={(open) =>
          setNegativoEditor((prev) => ({ ...prev, open }))
        }
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl">
          <DialogHeader>
            <DialogTitle className="text-fri-d4af37">Boleto negativo</DialogTitle>
            <DialogDescription className="text-gray-400">
              Deseja lançar esse valor como vale no próximo mês?
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-2 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-gray-300">Funcionário</span>
              <span className="text-white">
                {negativoEditor.linha?.nome || "-"}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-gray-300">Valor</span>
              <span className="text-red-500">
                R$ {money(negativoEditor.linha?.boleto || 0)}
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setNegativoEditor({ open: false, linha: null })}
            >
              Cancelar
            </Button>
            <Button
              className="bg-fr-d4af37 text-black hover:bg-fr-e6c760"
              onClick={lançarNegativoNoPróximoMês}
            >
              Adicionar no próximo mês
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={regraSemanaEditor.open}
        onOpenChange={(open) =>
          setRegraSemanaEditor((prev) => ({ ...prev, open }))
        }
      >
        <DialogContent className="border-fr-d4af37/20 bg-fr-080808/95 text-white shadow-[0_30px_100px_rgba(0,0,0,0.60)] backdrop-blur-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
  <DialogTitle className="text-fri-d4af37">
    Detalhe da regra
  </DialogTitle>

  <DialogDescription className="text-gray-400 text-xs">
    {(() => {
      const semana = detalheSemanaAtual?.semana;
      const linha = detalheSemanaAtual?.linha as any;

      const por =
        semana === 1 ? linha?.ultimaAlteracaoPor1 :
        semana === 2 ? linha?.ultimaAlteracaoPor2 :
        semana === 3 ? linha?.ultimaAlteracaoPor3 :
        semana === 4 ? linha?.ultimaAlteracaoPor4 :
        null;

      const em =
        semana === 1 ? linha?.ultimaAlteracaoEm1 :
        semana === 2 ? linha?.ultimaAlteracaoEm2 :
        semana === 3 ? linha?.ultimaAlteracaoEm3 :
        semana === 4 ? linha?.ultimaAlteracaoEm4 :
        null;

      return (
        <>
          Última alteração: {por || "Sistema"} •{" "}
          {em
            ? new Date(em).toLocaleString("pt-BR")
            : "Sem alterações"}
        </>
      );
    })()}
  </DialogDescription>
</DialogHeader>

          {detalheSemanaAtual && (
            <div className="space-y-4">
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-gray-300">Funcionário</span>
                  <span className="text-white">
                    {detalheSemanaAtual.linha.nome}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-gray-300">Função</span>
                  <span className="text-white">
                    {detalheSemanaAtual.linha.funcao}
                  </span>
                </div>
              </div>

              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-2 text-sm">
                <p className="font-semibold text-fri-d4af37">
                  {detalheSemanaAtual.metaTitulo}
                </p>

                {(detalheSemanaAtual as any).isConsultorSulMensal ? (
                  <div className="space-y-3">
                    {((detalheSemanaAtual as any).metasConsultorSul || []).map(
                      (
                        meta: {
                          minimo: number;
                          maximo: number | null;
                          faixa: string;
                          valorPorCarro: number;
                          premioAdicional: number;
                          premioAcumulado: number;
                        },
                        index: number
                      ) => {
                        const totalCarros = Number(detalheSemanaAtual.base || 0);
                        const faixaAtual =
                          totalCarros >= meta.minimo &&
                          (meta.maximo === null || totalCarros <= meta.maximo);

                        return (
                          <div
                            key={`meta-consultor-${index}`}
                            className={`rounded-lg border p-3 ${
                              faixaAtual
                                ? "border-green-500/40 bg-green-500/[0.06]"
                                : "border-white/[0.07] bg-black/20"
                            }`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <div>
                                <p
                                  className={
                                    faixaAtual
                                      ? "font-semibold text-green-400"
                                      : "font-semibold text-white"
                                  }
                                >
                                  {meta.faixa}
                                  {faixaAtual ? " • faixa atual" : ""}
                                </p>
                                <p className="mt-1 text-xs text-gray-400">
                                  R$ {money(meta.valorPorCarro)} por carro
                                </p>
                              </div>

                              <div className="text-left sm:text-right">
                                <p className="text-sm text-yellow-300">
                                  {meta.premioAdicional > 0
                                    ? `+ R$ ${money(meta.premioAdicional)}`
                                    : "Sem premiação"}
                                </p>
                                {meta.premioAcumulado > 0 && (
                                  <p className="mt-1 text-xs text-gray-400">
                                    Acumulado: R$ {money(meta.premioAcumulado)}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      }
                    )}

                    <p className="pt-1 text-xs text-gray-400">
                      As premiações são acumulativas.
                    </p>
                  </div>
                ) : (detalheSemanaAtual as any).isSupervisoraAci ? (
                  <div className="space-y-3">
                    <p className="text-xs text-gray-400">
                      Fixo de R$ {money(ACI_SUPERVISORA_SALARIO_FIXO)} + valor por carro
                      sobre o total de carros das 6 cidades. O valor da faixa vale para
                      todos os carros.
                    </p>

                    {FAIXAS_SUPERVISORA_ACI.map((meta, index) => {
                      const totalCarros = Number(detalheSemanaAtual.base || 0);
                      const faixaAtual =
                        totalCarros >= meta.minimo &&
                        (meta.maximo === null || totalCarros <= meta.maximo);

                      return (
                        <div
                          key={`meta-supervisora-aci-${index}`}
                          className={`flex items-center justify-between rounded-lg border p-3 ${
                            faixaAtual
                              ? "border-green-500/40 bg-green-500/[0.06]"
                              : "border-white/[0.07] bg-black/20"
                          }`}
                        >
                          <p
                            className={
                              faixaAtual
                                ? "font-semibold text-green-400"
                                : "font-semibold text-white"
                            }
                          >
                            {meta.faixa}
                            {faixaAtual ? " • faixa atual" : ""}
                          </p>
                          <p className="text-sm text-yellow-300">
                            R$ {money(meta.valorPorCarro)} por carro
                          </p>
                        </div>
                      );
                    })}

                    <div className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-white/[0.07] pt-3 text-xs sm:grid-cols-3">
                      {((detalheSemanaAtual as any).cidadesAci || []).map(
                        (cidade: { nome: string; carros: number }) => (
                          <div
                            key={cidade.nome}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="text-gray-400">{cidade.nome}</span>
                            <span className="text-white">
                              {cidade.carros.toLocaleString("pt-BR")}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </div>
                ) : detalheSemanaAtual.isSupervisor ? (
                  <div className="space-y-5">
                    <div>
                      <p className="mb-3 font-semibold text-fri-d4af37">
                        Meta da loja
                      </p>

                      <div className="space-y-2">
                        {(
                          (detalheSemanaAtual as any)
                            .supervisorMetasLoja || []
                        ).map(
                          (
                            meta: {
                              meta: number;
                              premio: number;
                            },
                            index: number
                          ) => {
                            const atingida =
                              Number(
                                (detalheSemanaAtual as any)
                                  .supervisorLiquidezLoja || 0
                              ) >= meta.meta;

                            return (
                              <div
                                key={`loja-${index}`}
                                className="flex items-center justify-between"
                              >
                                <span
                                  className={
                                    atingida
                                      ? "text-green-400 font-semibold"
                                      : "text-gray-300"
                                  }
                                >
                                  R$ {money(meta.meta)}
                                </span>

                                <span className="text-yellow-300">
                                  + R$ {money(meta.premio)}
                                </span>
                              </div>
                            );
                          }
                        )}
                      </div>

                      <div className="mt-3 border-t border-fr-d4af37/15 pt-3 flex items-center justify-between">
                        <span className="text-gray-300">
                          Liquidez atual da loja
                        </span>

                        <span className="font-bold text-white">
                          R${" "}
                          {money(
                            (detalheSemanaAtual as any)
                              .supervisorLiquidezLoja || 0
                          )}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-gray-300">
                          Premiação acumulada da loja
                        </span>

                        <span className="font-bold text-green-400">
                          R${" "}
                          {money(
                            (detalheSemanaAtual as any)
                              .supervisorTotalPremioLoja || 0
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="border-t border-fr-d4af37/15 pt-4">
                      <p className="mb-3 font-semibold text-fri-d4af37">
                        Meta do grupo
                      </p>

                      <div className="space-y-2">
                        {(
                          (detalheSemanaAtual as any)
                            .supervisorMetasGrupo || []
                        ).map(
                          (
                            meta: {
                              meta: number;
                              premioTotalGrupo: number;
                            },
                            index: number
                          ) => {
                            const atingida =
                              Number(
                                (detalheSemanaAtual as any)
                                  .supervisorTotalGrupo || 0
                              ) >= meta.meta;

                            return (
                              <div
                                key={`grupo-${index}`}
                                className="flex items-center justify-between"
                              >
                                <span
                                  className={
                                    atingida
                                      ? "text-green-400 font-semibold"
                                      : "text-gray-300"
                                  }
                                >
                                  R$ {money(meta.meta)}
                                </span>

                                <span className="text-yellow-300">
                                  + R$ {money(meta.premioTotalGrupo)}
                                </span>
                              </div>
                            );
                          }
                        )}
                      </div>

                      <div className="mt-3 flex items-center justify-between">
                        <span className="text-gray-300">
                          Recorde atual
                        </span>

                        <span className="text-yellow-300">
                          R${" "}
                          {money(
                            (detalheSemanaAtual as any)
                              .supervisorRecorde || 0
                          )}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-gray-300">
                          Prêmio ao superar o recorde
                        </span>

                        <span className="text-yellow-300">
                          0,1%
                        </span>
                      </div>

                      <div className="mt-3 border-t border-fr-d4af37/15 pt-3 flex items-center justify-between">
                        <span className="text-gray-300">
                          Liquidez atual do grupo
                        </span>

                        <span className="font-bold text-white">
                          R${" "}
                          {money(
                            (detalheSemanaAtual as any)
                              .supervisorTotalGrupo || 0
                          )}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-gray-300">
                          Premiação do grupo por loja
                        </span>

                        <span className="font-bold text-green-400">
                          R${" "}
                          {money(
                            (detalheSemanaAtual as any)
                              .supervisorTotalPremioGrupo || 0
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-gray-300 whitespace-pre-wrap break-words">
                    {(detalheSemanaAtual as any).metaDescricao ||
                      detalheSemanaAtual.linha.regraMeta ||
                      "Sem meta cadastrada"}
                  </p>
                )}
              </div>

              {!detalheSemanaAtual.isSupervisor && (
              <div className="rounded-md border border-fr-d4af37/15 bg-fr-0d0d0d p-4 space-y-3 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-gray-300">
                    {detalheSemanaAtual.baseLabel}
                  </span>
                  <span className="text-white">
                    {detalheSemanaAtual.isConsultor ||
                    detalheSemanaAtual.isRecepcao
                      ? detalheSemanaAtual.base.toLocaleString("pt-BR")
                      : `R$ ${money(detalheSemanaAtual.base)}`}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-gray-300">
                    {detalheSemanaAtual.isConsultor ||
                    detalheSemanaAtual.isRecepcao ||
                    detalheSemanaAtual.isSupervisor
                      ? "Regra aplicada"
                      : "% aplicado"}
                  </span>
                  {(detalheSemanaAtual as any).isConsultorSulMensal ||
                  (detalheSemanaAtual as any).isSupervisoraAci ? (
                    <span className="font-semibold text-yellow-300">
                      R$ {money(detalheSemanaAtual.percentual || 0)} / carro
                    </span>
                  ) : (
                  <Input
  type="number"
  step="0.01"
  defaultValue={Number(detalheSemanaAtual.percentual || 0)}
  className="w-28 text-right border-yellow-500/30 bg-black text-yellow-300 font-semibold"
  onBlur={async (e) => {
    const valorDigitado = e.target.value.trim();
    const valor = valorDigitado === "" ? null : Number(valorDigitado);

    const semana = regraSemanaEditor.semana;
    const linha = regraSemanaEditor.linha;

    if (!linha || !semana) return;

if (semana === 7) {
  const liquidez = Number((linha as any).sem5Extra || 0);
  const percentualAutomatico = Number((linha as any).perc5Extra || 0);
  const percentualFinal = valor ?? percentualAutomatico;
  const valorComissao = Number(
    (linha.funcao === "consultor_vendas"
      ? liquidez * percentualFinal
      : liquidez * (percentualFinal / 100)
    ).toFixed(2)
  );
  const patch = {
    perc5Extra: percentualFinal,
    com5Extra: valorComissao,
    percManual5Extra: valor,
  };

  const linhaAtualizada = { ...linha, ...patch } as any;
  linhaAtualizada.totalComissao =
    Number(linhaAtualizada.com1 || 0) +
    Number(linhaAtualizada.com2 || 0) +
    Number(linhaAtualizada.com3 || 0) +
    Number(linhaAtualizada.com4 || 0) +
    Number(linhaAtualizada.com5Extra || 0) +
    Number(linhaAtualizada.comissaoFuncaoAnterior || 0);

  setRegraSemanaEditor((prev) => ({ ...prev, linha: linhaAtualizada }));
  setFolhas((prev) =>
    prev.map((f) =>
      f.funcionarioId === linha.funcionarioId &&
      f.loja_id === lojaId &&
      f.ano === ano &&
      f.mes === mes
        ? { ...f, ...patch }
        : f
    )
  );

  await upsertFolhaBaseMutation.mutateAsync({
    funcionarioId: linha.funcionarioId,
    lojaId,
    ano,
    mes,
    semana: 7,
    funcaoSemana: (linha as any).funcaoSemana5 ?? undefined,
    composicaoSemana: (linha as any).composicaoSemana5 ?? undefined,
    liquidez,
    percentualComissao: percentualFinal,
    percentualManual: valor,
    valorComissao,
    ultimaAlteracaoPor: usuarioLogado,
    ultimaAlteracaoEm: new Date(),
  });
  return;
}

if (
  linha.funcao === "gerente" &&
  (linha.loja_id === 3 || linha.loja_id === 6 || linha.loja_id === 7) &&
  semana === 5
) {
  const liquidez = Number((linha as any).liquidezLojaGerente || 0);

  const percentualFinal =
    valor ?? Number((linha as any).percLojaGerente || 0);

  const valorComissao = Number(
    (liquidez * (percentualFinal / 100)).toFixed(2)
  );

  const patch = {
    percLojaGerente: percentualFinal,
    comLojaGerente: valorComissao,
  };

  setFolhas((prev) =>
    prev.map((f) =>
      f.funcionarioId === linha.funcionarioId &&
      f.loja_id === lojaId &&
      f.ano === ano &&
      f.mes === mes
        ? { ...f, ...patch }
        : f
    )
  );

  await upsertFolhaBaseMutation.mutateAsync({
    funcionarioId: linha.funcionarioId,
    lojaId,
    ano,
    mes,
    semana: 5,
    liquidez,
    percentualComissao: percentualFinal,
    percentualManual: valor,
    valorComissao,
    ultimaAlteracaoPor: usuarioLogado,
    ultimaAlteracaoEm: new Date(),
  });

  return;
}

    const percentualAutomatico =
      semana === 1
        ? linha.perc1
        : semana === 2
        ? linha.perc2
        : semana === 3
        ? linha.perc3
        : linha.perc4;

    const percentualFinal = valor ?? percentualAutomatico;

    const liquidez =
      semana === 1
        ? Number(linha.sem1 || 0)
        : semana === 2
        ? Number(linha.sem2 || 0)
        : semana === 3
        ? Number(linha.sem3 || 0)
        : Number(linha.sem4 || 0);

    const valorComissao = Number(
      (
        linha.funcao === "consultor_vendas"
          ? liquidez * percentualFinal
          : liquidez * (percentualFinal / 100)
      ).toFixed(2)
    );

    const patch =
      semana === 1
        ? { perc1: percentualFinal, com1: valorComissao, percManual1: valor }
        : semana === 2
        ? { perc2: percentualFinal, com2: valorComissao, percManual2: valor }
        : semana === 3
        ? { perc3: percentualFinal, com3: valorComissao, percManual3: valor }
        : { perc4: percentualFinal, com4: valorComissao, percManual4: valor };

    const linhaAtualizada = {
         ...linha,
         ...patch,
         ultimaAlteracaoPor: usuarioLogado,
         ultimaAlteracaoEm: new Date(),
       } as any;

    setRegraSemanaEditor((prev) => ({
      ...prev,
      linha: linhaAtualizada as LinhaComQuadrante,
    }));

    setFolhas((prev) =>
      prev.map((f) =>
        f.funcionarioId === linha.funcionarioId &&
        f.loja_id === lojaId &&
        f.ano === ano &&
        f.mes === mes
          ? { ...f, ...patch }
          : f
      )
    );

    try {
      await upsertFolhaBaseMutation.mutateAsync({
        funcionarioId: linha.funcionarioId,
        lojaId,
        ano,
        mes,
        semana,
        liquidez,
        percentualComissao: percentualFinal,
        percentualManual: valor,
        valorComissao,

        ultimaAlteracaoPor: usuarioLogado,
        ultimaAlteracaoEm: new Date(),
      });

    } catch (err) {
      console.error(err);
    }
  }}
/>
                  )}
                </div>

                {(detalheSemanaAtual as any).isConsultorSulMensal && (
                  <div className="flex items-center justify-between">
                    <span className="text-gray-300">Premiação acumulada</span>
                    <span className="font-semibold text-yellow-300">
                      R$ {money((detalheSemanaAtual as any).premiacaoConsultorSul || 0)}
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-between border-t border-fr-d4af37/15 pt-3">
                  <span className="text-white font-semibold">
                    {detalheSemanaAtual.isSupervisor
                      ? "Premiação da loja"
                      : "Valor do período"}
                  </span>
                  <span className="text-green-400 font-bold">
                    R$ {money(detalheSemanaAtual.comissao)}
                  </span>
                </div>
              </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() =>
                setRegraSemanaEditor({
                  open: false,
                  linha: null,
                  semana: null,
                })
              }
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
