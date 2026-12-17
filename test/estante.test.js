// Testes automatizados (sem dependências extras): usa o test runner nativo do Node.
// Rodar com: npm test
//
// Os testes trabalham em uma CÓPIA temporária do projeto, então o seu
// livros.json real nunca é alterado.

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTA = 8080;
const BASE = `http://localhost:${PORTA}`;

const SEED = [
  { titulo: "Dom Casmurro", autor: "Machado de Assis", paginas: 256, status: "Lido" },
  { titulo: "O Hobbit", autor: "J.R.R. Tolkien", paginas: 310, status: "Lendo" },
];

let tmp;
let arquivoJson;
let servidor;
let model;

const lerJson = () => JSON.parse(fs.readFileSync(arquivoJson, "utf-8"));
const resetar = (dados = SEED) =>
  fs.writeFileSync(arquivoJson, JSON.stringify(dados, null, 2));

function copiarProjeto(destino) {
  fs.cpSync(RAIZ, destino, {
    recursive: true,
    filter: (origem) => {
      const nome = path.basename(origem);
      return nome !== "node_modules" && nome !== ".git" && nome !== "test";
    },
  });
  // reaproveita as dependências já instaladas
  fs.symlinkSync(path.join(RAIZ, "node_modules"), path.join(destino, "node_modules"), "dir");
}

function iniciarServidor(cwd) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ["app.js"], { cwd });
    let saida = "";
    const limite = setTimeout(
      () => reject(new Error(`Servidor não iniciou em 5s. Saída:\n${saida}`)),
      5000
    );
    proc.stdout.on("data", (d) => {
      saida += d;
      if (saida.includes("Servidor rodando")) {
        clearTimeout(limite);
        resolve({ proc, saida });
      }
    });
    proc.stderr.on("data", (d) => {
      saida += d;
    });
    proc.on("exit", (codigo) => {
      clearTimeout(limite);
      reject(new Error(`Servidor encerrou (código ${codigo}). Saída:\n${saida}`));
    });
  });
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "estante-"));
  copiarProjeto(tmp);
  arquivoJson = path.join(tmp, "livros.json");
  resetar();

  // o model lê "livros.json" relativo ao diretório atual
  process.chdir(tmp);
  model = await import(pathToFileURL(path.join(tmp, "models", "livroModel.js")).href);

  const { proc, saida } = await iniciarServidor(tmp);
  servidor = proc;
  servidor.removeAllListeners("exit");
  assert.match(saida, /http:\/\/localhost:8080/);
});

after(() => {
  servidor?.kill();
  process.chdir(RAIZ);
  fs.rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => resetar());

describe("Model (livroModel.js)", () => {
  test("carregaLivros lê os livros do arquivo", () => {
    const livros = model.carregaLivros();
    assert.equal(livros.length, 2);
    assert.equal(livros[0].titulo, "Dom Casmurro");
  });

  test("carregaLivros devolve [] se o arquivo estiver inválido", () => {
    fs.writeFileSync(arquivoJson, "isso não é json");
    assert.deepEqual(model.carregaLivros(), []);
  });

  test("carregaLivros devolve [] se o arquivo não existir", () => {
    fs.rmSync(arquivoJson);
    assert.deepEqual(model.carregaLivros(), []);
  });

  test("salvarLivros grava JSON formatado com 2 espaços", () => {
    model.salvarLivros([{ titulo: "A", autor: "B", paginas: 1, status: "Lendo" }]);
    const bruto = fs.readFileSync(arquivoJson, "utf-8");
    assert.equal(
      bruto,
      JSON.stringify([{ titulo: "A", autor: "B", paginas: 1, status: "Lendo" }], null, 2)
    );
  });

  test("adicionarLivro inclui no fim e persiste", () => {
    model.adicionarLivro({ titulo: "1984", autor: "Orwell", paginas: 328, status: "Lendo" });
    const livros = lerJson();
    assert.equal(livros.length, 3);
    assert.equal(livros[2].titulo, "1984");
  });

  test("alterarStatus alterna Lendo -> Lido e Lido -> Lendo", () => {
    model.alterarStatus(1);
    assert.equal(lerJson()[1].status, "Lido");
    model.alterarStatus(0);
    assert.equal(lerJson()[0].status, "Lendo");
    model.alterarStatus(1);
    assert.equal(lerJson()[1].status, "Lendo");
  });

  test("alterarStatus com índice inexistente não quebra nem altera dados", () => {
    assert.doesNotThrow(() => model.alterarStatus(99));
    assert.deepEqual(lerJson(), SEED);
  });

  test("removerLivro remove o item correto", () => {
    model.removerLivro(0);
    const livros = lerJson();
    assert.equal(livros.length, 1);
    assert.equal(livros[0].titulo, "O Hobbit");
  });

  test("removerLivro com índice inexistente não altera dados", () => {
    assert.doesNotThrow(() => model.removerLivro(99));
    assert.doesNotThrow(() => model.removerLivro(-1));
    assert.deepEqual(lerJson(), SEED);
  });
});

describe("Rotas HTTP (Controller + Views)", () => {
  test("GET / renderiza a página inicial", async () => {
    const res = await fetch(`${BASE}/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Bem-vindo/);
    assert.match(html, /href="\/livros"/);
  });

  test("GET /livros lista os livros com resumo da estante", async () => {
    const res = await fetch(`${BASE}/livros`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Dom Casmurro/);
    assert.match(html, /Machado de Assis/);
    assert.match(html, /O Hobbit/);
    assert.match(html, /Total de livros/);
    assert.match(html, /Marcar como Lido/); // O Hobbit está "Lendo"
    assert.match(html, /Marcar como Lendo/); // Dom Casmurro está "Lido"
    assert.match(html, /\/livros\/remover\/0/);
    assert.match(html, /\/livros\/remover\/1/);
  });

  test("resumo da estante calcula total, concluídos e páginas lidas", async () => {
    const html = await (await fetch(`${BASE}/livros`)).text();
    const valores = [...html.matchAll(/text-3xl font-bold[^>]*>(\d+)</g)].map((m) => m[1]);
    assert.deepEqual(valores, ["2", "1", "256"]);
  });

  test("GET /livros com estante vazia mostra mensagem", async () => {
    resetar([]);
    const html = await (await fetch(`${BASE}/livros`)).text();
    assert.match(html, /Nenhum livro cadastrado/);
  });

  test("GET /livros/novo renderiza o formulário semântico com validações", async () => {
    const res = await fetch(`${BASE}/livros/novo`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<form[^>]*action="\/livros\/novo"[^>]*method="POST"/i);
    assert.match(html, /<fieldset/);
    assert.match(html, /<legend/);
    assert.match(html, /<menu/);
    assert.match(html, /type="text"[^>]*name="titulo"[^>]*required|name="titulo"[^>]*required/);
    assert.match(html, /name="autor"[^>]*required/);
    assert.match(html, /type="number"[^>]*name="paginas"[^>]*min="1"[^>]*required/);
  });

  test("POST /livros/novo cadastra com status inicial 'Lendo' e redireciona", async () => {
    const res = await fetch(`${BASE}/livros/novo`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ titulo: "1984", autor: "George Orwell", paginas: "328" }),
    });
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /\/livros$/);

    const livros = lerJson();
    assert.equal(livros.length, 3);
    assert.deepEqual(livros[2], {
      titulo: "1984",
      autor: "George Orwell",
      paginas: 328,
      status: "Lendo",
    });
    assert.equal(typeof livros[2].paginas, "number");
  });

  test("GET /livros/status/:indice alterna o status e redireciona", async () => {
    const res = await fetch(`${BASE}/livros/status/1`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /\/livros$/);
    assert.equal(lerJson()[1].status, "Lido");
  });

  test("GET /livros/remover/:indice remove e redireciona", async () => {
    const res = await fetch(`${BASE}/livros/remover/0`, { redirect: "manual" });
    assert.equal(res.status, 302);
    assert.match(res.headers.get("location"), /\/livros$/);
    const livros = lerJson();
    assert.equal(livros.length, 1);
    assert.equal(livros[0].titulo, "O Hobbit");
  });

  test("índice inválido nas rotas não derruba o servidor", async () => {
    const a = await fetch(`${BASE}/livros/status/99`, { redirect: "manual" });
    const b = await fetch(`${BASE}/livros/remover/99`, { redirect: "manual" });
    assert.equal(a.status, 302);
    assert.equal(b.status, 302);
    assert.deepEqual(lerJson(), SEED);
    const ok = await fetch(`${BASE}/livros`);
    assert.equal(ok.status, 200);
  });

  test("conteúdo cadastrado é escapado na tela (sem XSS)", async () => {
    model.adicionarLivro({
      titulo: "<script>alert(1)</script>",
      autor: "x",
      paginas: 1,
      status: "Lendo",
    });
    const html = await (await fetch(`${BASE}/livros`)).text();
    assert.ok(!html.includes("<script>alert(1)</script>"));
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  test("rota inexistente responde 404", async () => {
    const res = await fetch(`${BASE}/nao-existe`);
    assert.equal(res.status, 404);
  });
});

describe("HTML5 semântico e extras", () => {
  test("páginas usam header, nav, main e footer", async () => {
    for (const rota of ["/", "/livros", "/livros/novo"]) {
      const html = await (await fetch(`${BASE}${rota}`)).text();
      assert.match(html, /<header/, `${rota} sem <header>`);
      assert.match(html, /<nav/, `${rota} sem <nav>`);
      assert.match(html, /<main/, `${rota} sem <main>`);
      assert.match(html, /<\/main>/, `${rota} sem </main>`);
      assert.match(html, /<footer/, `${rota} sem <footer>`);
      assert.match(html, /<small>/, `${rota} sem <small> no rodapé`);
      assert.match(html, /cdn\.tailwindcss\.com/, `${rota} sem Tailwind`);
    }
  });

  test("menu de navegação tem os três links", async () => {
    const html = await (await fetch(`${BASE}/`)).text();
    assert.match(html, /href="\/"[^>]*>Início/);
    assert.match(html, /href="\/livros"[^>]*>Meus Livros/);
    assert.match(html, /href="\/livros\/novo"[^>]*>Cadastrar Livro/);
  });

  test("link de remover pede confirmação (desafio extra)", async () => {
    const html = await (await fetch(`${BASE}/livros`)).text();
    assert.match(html, /onclick="return confirm\(/);
  });
});
