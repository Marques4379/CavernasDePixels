# Cavernas de Pixel V7: Firebase + Android

Branch `firebase-v7`. A `cavernas-v6.html`, o zip `CavernasDePixel-Android-Projeto.zip` e o workflow `build-apk.yml` originais **não foram alterados**.

## O que há de novo

| Arquivo | Função |
|---|---|
| `cavernas-v7.html` | V6 + login por e-mail/senha (Firebase Auth) + save na nuvem (Firestore) + backup local |
| `android/` | Projeto Android (WebView) atualizado; copia o `cavernas-v7.html` para os assets no build |
| `.github/workflows/build-apk-v7.yml` | Gera o APK debug a partir de `android/` (roda manualmente ou ao dar push na branch) |
| `firestore.rules` | Regras sugeridas: cada jogador só lê/grava `users/{seuUid}` |

## Como o salvamento funciona

- O **backup local** (`localStorage`) é gravado a cada 5 s, sempre, com ou sem internet.
- A **nuvem** recebe o progresso no máximo 1 vez por minuto (e ao sair, ao ir para segundo plano e no primeiro login), só se algo mudou.
- Documento: `users/{uid}` com os campos `save` (texto JSON), `t` (inteiro, milissegundos) e `v` (inteiro, versão = 7).
- Ao entrar, vale o progresso **mais recente** entre nuvem e aparelho. A versão descartada fica guardada em `cavernas:nuvem:<uid>:anterior`.
- Sem conexão no login: joga com o backup local e **não** envia nada à nuvem naquela sessão (evita sobrescrever progresso novo com um velho). Sem conexão **e** sem backup: não deixa começar jogo novo.
- A senha nunca é guardada. Só ficam no aparelho o uid, o e-mail e o *refresh token*.
- Os perfis locais antigos (nome + senha de até 3 dígitos) continuam existindo em "Jogar offline". Eles são só uma trava local, não segurança.
- Usa as APIs REST oficiais do Firebase (Authentication e Firestore), sem SDK e sem CDN. O app não depende de carregar scripts externos.

## O que VOCÊ ainda precisa fazer

1. **Colar o firebaseConfig** em `cavernas-v7.html` (bloco `window.FIREBASE_CONFIG`, no topo). O jogo só usa `apiKey` e `projectId`. Enquanto estiverem como `COLE_...`, o jogo roda só com perfis locais.
2. **Conferir as regras do Firestore** (Console > Firestore > Regras). Se as suas já limitam `users/{uid}` ao dono, não precisa trocar. Se usam outro caminho, ou se só liberam subcoleções, ou se estão no modo de teste, publique o conteúdo de `firestore.rules`. Elas permitem só `users/{uid}`, com os campos `save`, `t`, `v`, e bloqueiam apagar.
3. **Console > Authentication > Método de login**: confirmar que "E-mail/senha" está ativado (você disse que já está).
4. **Chave de API**: se você restringiu a chave no Google Cloud Console (Credenciais), ela precisa aceitar as APIs *Identity Toolkit*, *Token Service* e *Cloud Firestore*. Se a restrição for por site (referrer), inclua `https://appassets.androidplatform.net/*`. Se não restringiu nada, não precisa fazer nada.
5. **Domínios autorizados** do Authentication: não são necessários para e-mail/senha.
6. **Gerar o APK**: GitHub > Actions > "Build Cavernas de Pixel APK (V7 Firebase)" > Run workflow (ou Android Studio com JDK 17 abrindo a pasta `android/` dentro do clone completo do repositório; o build precisa enxergar o `cavernas-v7.html` na pasta acima).
7. **Testar no celular** (não foi possível aqui): login real, teclado no formulário em tela cheia, "Salvar e sair", mandar o app para segundo plano e voltar, modo avião.

## Ainda não existe

- Apagar conta dentro do jogo (a Google Play exige isso se você publicar na loja).
- Importar um perfil local antigo para dentro de uma conta.
- Firebase App Check (proteção contra uso abusivo da API).
- Verificação de e-mail.
- Resolução de conflito mais esperta que "o mais recente vence" (relógios de aparelhos diferentes podem divergir).
