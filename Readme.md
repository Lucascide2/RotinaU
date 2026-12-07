# Guia de instalação e publicação do aplicativo

Este documento apresenta as instruções necessárias para configurar e executar uma versão própria da aplicação, contemplando a implantação do backend em um servidor VPS (incluindo o banco de dados PostgreSQL) e a geração das versões Android e Web do frontend.

# 1. Backend

O backend será executado em um servidor próprio (VPS ou servidor físico), permitindo que a aplicação utilize uma infraestrutura independente.

## 1.1. Preparação do servidor e domínio

Primeiramente, adquira ou configure um servidor VPS e um domínio próprio.

Após a contratação:

1. Obtenha o endereço IP público (preferencialmente um IP elástico ou estático) do servidor.
2. Configure o DNS do domínio para apontar para esse endereço IP.
3. Aguarde a propagação das alterações de DNS.

Recomenda-se utilizar um subdomínio específico para a API, como `api.meudominio.com`.

## 1.2. Instalação do Nginx e configuração inicial

O Nginx será utilizado como proxy reverso, recebendo as requisições externas e encaminhando-as para o backend.

Instale o Nginx:

```bash
sudo apt update
sudo apt install nginx -y
```

Verifique se o serviço está em execução:

```bash
sudo systemctl status nginx
```

Caso não esteja ativo, execute:

```bash
sudo systemctl enable nginx
sudo systemctl start nginx
```

### Configuração do firewall

Instale o UFW (Uncomplicated Firewall), responsável pelo gerenciamento das regras de firewall do servidor:

```bash
sudo apt install ufw -y
```

Antes de habilitar o firewall, permita as conexões SSH para evitar a perda de acesso remoto:

```bash
sudo ufw allow OpenSSH
```

Em seguida, libere as portas HTTP e HTTPS:

```bash
sudo ufw allow 'Nginx Full'
```

Configure as políticas padrão:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
```

Habilite o firewall:

```bash
sudo ufw enable
```

Verifique as regras configuradas:

```bash
sudo ufw status verbose
```

**Importante:** além das regras do UFW, configure o firewall ou grupo de segurança do provedor VPS para permitir:

- Porta 22 (SSH): acesso restrito ao seu endereço IP.
- Porta 80 (HTTP): acesso público (`0.0.0.0/0`).
- Porta 443 (HTTPS): acesso público (`0.0.0.0/0`).

Caso utilize IPv6, configure também as regras correspondentes.

### Instalação do Certbot

O Certbot será utilizado para obter e configurar gratuitamente os certificados SSL/TLS fornecidos pela Let's Encrypt.

Instale o Snap:

```bash
sudo apt install snapd -y
```

Atualize o Snap:

```bash
sudo snap install core
sudo snap refresh core
```

Instale o Certbot:

```bash
sudo snap install --classic certbot
```

Crie um link simbólico para facilitar sua execução:

```bash
sudo ln -s /snap/bin/certbot /usr/local/bin/certbot
```

Verifique se a instalação foi realizada corretamente:

```bash
certbot --version
```

## 1.3. Configuração do Nginx

Crie um arquivo de configuração para o domínio da API:

```bash
sudo nano /etc/nginx/sites-available/api.meudominio.com
```

Adicione o seguinte conteúdo:

```nginx
server {
    listen 80;
    listen [::]:80;

    server_name api.meudominio.com;

    location / {
        proxy_pass http://127.0.0.1:3000;

        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Substitua `api.meudominio.com` pelo domínio configurado e ajuste a porta `3000` caso o backend utilize outra porta.

Habilite a configuração criando um link simbólico:

```bash
sudo ln -s /etc/nginx/sites-available/api.meudominio.com /etc/nginx/sites-enabled/
```

Se não houver outros sites hospedados que dependam da configuração padrão, remova-a:

```bash
sudo rm -f /etc/nginx/sites-enabled/default
```

Verifique se a configuração está correta:

```bash
sudo nginx -t
```

Se não houver erros, recarregue o serviço:

```bash
sudo systemctl reload nginx
```

## 1.4. Geração do certificado SSL/TLS

Com o domínio apontando corretamente para o servidor e o Nginx configurado, solicite o certificado:

```bash
sudo certbot --nginx -d api.meudominio.com
```

Substitua o domínio pelo endereço configurado para sua API e forneça as informações solicitadas pelo Certbot.

Durante o processo, será possível configurar o redirecionamento automático de requisições HTTP para HTTPS.

Após a conclusão, verifique se o certificado foi gerado:

```bash
sudo certbot certificates
```

Os arquivos do certificado estarão disponíveis no diretório:

```text
/etc/letsencrypt/live/api.meudominio.com/
```

Os principais arquivos são:

- `fullchain.pem`: certificado e cadeia de certificação.
- `privkey.pem`: chave privada do certificado.

**Atenção:** mantenha a chave privada protegida e nunca a disponibilize publicamente ou a inclua no repositório Git.

Recarregue o Nginx:

```bash
sudo systemctl reload nginx
```

Por fim, teste a renovação automática do certificado:

```bash
sudo certbot renew --dry-run
```

Se o teste for concluído com sucesso, a renovação estará funcionando corretamente.

## 1.5. Importação e configuração do projeto

Com a infraestrutura preparada, importe o projeto para o servidor.

Clone o repositório utilizando o Git:

```bash
git clone URL_DO_REPOSITORIO
```

Acesse o diretório do projeto:

```bash
cd NOME_DO_PROJETO
```

Entre no diretório do backend e configure as variáveis de ambiente.

Caso exista um arquivo `.env.local` disponibilizado como modelo, crie uma cópia com o nome `.env`:

```bash
cp .env.local .env
```

Edite o arquivo:

```bash
nano .env
```

Atualize os campos necessários com os valores correspondentes à sua instalação, especialmente aqueles relacionados a credenciais, configurações do servidor e serviços externos. O campo `DATABASE_URL` será preenchido na próxima etapa, após a criação do banco de dados.

**Importante:** não compartilhe o arquivo `.env` nem o envie para o repositório Git.

## 1.6. Banco de dados PostgreSQL

O backend utiliza o PostgreSQL como banco de dados. Nesta etapa, ele será instalado no próprio servidor VPS, configurado e mantido ativo, e o schema da aplicação será criado a partir do arquivo `backend/sql/schema.sql`.

### Instalação do PostgreSQL

Instale o PostgreSQL e os módulos adicionais:

```bash
sudo apt update
sudo apt install postgresql postgresql-contrib -y
```

Habilite a inicialização automática do serviço e inicie-o:

```bash
sudo systemctl enable postgresql
sudo systemctl start postgresql
```

Verifique se o serviço está ativo:

```bash
sudo systemctl status postgresql
```

Confirme também que o servidor está aceitando conexões:

```bash
pg_lsclusters
```

O cluster deve aparecer com o status `online`.

### Definição da senha do usuário `postgres`

Acesse o console do PostgreSQL com o usuário administrador:

```bash
sudo -u postgres psql
```

Dentro do console, defina a senha do usuário `postgres`, substituindo `senha` por uma senha forte:

```sql
ALTER USER postgres WITH PASSWORD 'senha';
```

### Criação do banco de dados

Ainda no console do PostgreSQL, crie o banco de dados da aplicação:

```sql
CREATE DATABASE rotinau;
```

Verifique se o banco foi criado:

```sql
\l
```

Saia do console:

```sql
\q
```

### Criação do schema

O arquivo `schema.sql` contém os comandos de criação das tabelas e demais estruturas do banco. A partir da raiz do projeto clonado, execute:

```bash
psql "postgres://postgres:senha@localhost:5432/rotinau" -f backend/sql/schema.sql
```

Substitua `senha` pela senha definida anteriormente.

Para conferir se as tabelas foram criadas, abra o console conectado ao banco:

```bash
psql "postgres://postgres:senha@localhost:5432/rotinau"
```

E liste as tabelas:

```sql
\dt
```

Saia com `\q`.

### Configuração do `.env` do backend

**Lembrete:** ajuste o arquivo `.env` do backend (`backend/.env`) para que o campo `DATABASE_URL` aponte para o banco criado:

```bash
nano backend/.env
```

```env
DATABASE_URL=postgres://postgres:senha@localhost:5432/rotinau
```

Substitua `senha` pela senha definida para o usuário `postgres`. Caso a senha contenha caracteres especiais (como `@`, `#`, `/` ou `:`), eles precisam ser codificados em formato URL (por exemplo, `@` torna-se `%40`).

### Segurança e disponibilidade

- Por padrão, o PostgreSQL aceita conexões apenas de `localhost`, o que é suficiente, pois o backend roda no mesmo servidor. **Não** libere a porta `5432` no UFW nem no firewall do provedor VPS.
- O serviço foi habilitado com `systemctl enable`, portanto será iniciado automaticamente após reinicializações do servidor.
- Para reiniciar o banco, utilize `sudo systemctl restart postgresql`, e para consultar os logs, `sudo journalctl -u postgresql`.
- Recomenda-se realizar backups periódicos, por exemplo:

```bash
pg_dump "postgres://postgres:senha@localhost:5432/rotinau" > backup_rotinau.sql
```

## 1.7. Instalação das dependências do backend

Acesse o diretório do backend:

```bash
cd backend
```

Instale as dependências:

```bash
npm install
```

## 1.8. Inicialização do backend

Após configurar as variáveis de ambiente (incluindo o `DATABASE_URL`), criar o banco de dados e instalar as dependências, inicie o servidor:

```bash
npm run start
```

O backend deverá começar a executar utilizando as configurações definidas no arquivo `.env` e conectando-se ao banco de dados PostgreSQL.

### Execução contínua com PM2 (recomendado)

Para manter o backend em execução mesmo após o encerramento da sessão SSH, recomenda-se utilizar o PM2, um gerenciador de processos para aplicações Node.js.

Instale-o globalmente:

```bash
sudo npm install -g pm2
```

Inicie o backend:

```bash
pm2 start npm --name backend -- run start
```

Salve a configuração dos processos:

```bash
pm2 save
```

Configure a inicialização automática do PM2:

```bash
pm2 startup
```

Execute também o comando adicional apresentado pelo próprio PM2, caso seja solicitado.

Para verificar o estado da aplicação:

```bash
pm2 status
```

Para consultar os logs:

```bash
pm2 logs backend
```

# 2. Frontend

O frontend pode ser disponibilizado em duas plataformas: Android e Web.

A geração dessas versões é realizada separadamente, utilizando as ferramentas do ecossistema Expo.

## 2.1. Preparação do ambiente

Na sua máquina local, clone o mesmo repositório utilizado na configuração do backend, caso ainda não tenha feito isso.

Acesse o diretório do frontend:

```bash
cd frontend
```

Instale as dependências:

```bash
npm install
```

Certifique-se de que as variáveis de ambiente necessárias estejam configuradas antes de gerar os builds.

# 3. Geração da versão Android

A geração do aplicativo Android será realizada utilizando o EAS Build, serviço de compilação em nuvem disponibilizado pelo Expo.

### 3.1. Instalação do EAS CLI

Instale a ferramenta globalmente:

```bash
npm install -g eas-cli
```

### 3.2. Autenticação no Expo

Caso ainda não possua uma conta, crie uma gratuitamente no site do Expo.

Em seguida, realize o login:

```bash
eas login
```

### 3.3. Configuração do projeto

Execute o comando:

```bash
eas build:configure
```

Esse procedimento configura o projeto para utilizar o EAS Build e cria o arquivo `eas.json`, caso necessário.

Verifique se o perfil `preview` está configurado para gerar APK. Exemplo:

```json
{
  "build": {
    "preview": {
      "distribution": "internal",
      "android": {
        "buildType": "apk"
      }
    }
  }
}
```

### 3.4. Geração do APK

Execute:

```bash
eas build --platform android --profile preview
```

O Expo iniciará o processo de compilação na nuvem.

**Observação:** a compilação pode levar alguns minutos, dependendo da complexidade do projeto e da fila de processamento do serviço.

Após a conclusão, será disponibilizado um link para baixar o arquivo APK.

Baixe o arquivo e transfira-o para o dispositivo Android desejado. Caso necessário, autorize a instalação de aplicativos provenientes dessa fonte e conclua a instalação.

# 4. Publicação da versão Web

A versão Web será gerada utilizando o Expo e publicada por meio da plataforma Vercel.

## 4.1. Configuração das variáveis de ambiente

Antes de gerar o build, crie uma cópia do arquivo `.env.example`:

```bash
cp .env.example .env
```

Edite o arquivo:

```bash
nano .env
```

Atualize as variáveis necessárias, especialmente a URL da API, que deverá apontar para o domínio HTTPS configurado anteriormente.

Exemplo:

```env
EXPO_PUBLIC_API_URL=https://api.meudominio.com
```

Utilize o nome da variável efetivamente esperado pelo código do projeto, caso seja diferente do exemplo.

## 4.2. Configuração do Vercel

Na raiz do frontend, crie um arquivo chamado `vercel.json`:

```json
{
  "rewrites": [
    {
      "source": "/(.*)",
      "destination": "/index.html"
    }
  ]
}
```

Essa configuração permite que as rotas da aplicação sejam direcionadas corretamente para o arquivo principal, evitando erros de navegação em aplicações que utilizam roteamento no frontend.

## 4.3. Geração do build Web

Execute:

```bash
npm run build:web
```

Esse comando deverá executar a exportação da aplicação para Web e copiar o arquivo `vercel.json` para o diretório de saída `dist`.

Ao final, verifique se o diretório `dist` contém os arquivos gerados e o `vercel.json`.

**Observação:** o comando de build precisa estar configurado no `package.json`. Por exemplo, em ambientes Windows:

```json
{
  "scripts": {
    "build:web": "npx expo export --platform web && copy vercel.json dist/"
  }
}
```

Em ambientes Linux ou macOS, utilize `cp` no lugar de `copy`.

## 4.4. Publicação na Vercel

Acesse a plataforma [Vercel](https://vercel.com/) e siga os passos:

1. Crie uma conta ou faça login.
2. Crie um novo projeto.
3. Importe o repositório Git ou faça o deploy do diretório de saída.
4. Configure o diretório de saída (*Output Directory*) como `dist`.
5. Configure as variáveis de ambiente necessárias para a aplicação.
6. Realize a publicação.

Após a conclusão do deploy, a Vercel disponibilizará um endereço público para acessar a aplicação.

Caso deseje utilizar um domínio próprio, acesse as configurações do projeto na Vercel e configure o domínio personalizado, seguindo as instruções de DNS fornecidas pela plataforma.

# 5. Considerações finais

Após concluir as etapas, a infraestrutura deverá estar organizada da seguinte maneira:

- **Backend:** executado no servidor VPS, com gerenciamento de processos pelo PM2 e acesso externo protegido pelo Nginx e HTTPS.
- **Banco de dados:** PostgreSQL instalado no próprio VPS, ativo como serviço do sistema, acessível apenas localmente e com o schema criado a partir de `backend/sql/schema.sql`.
- **Android:** disponibilizado por meio de um arquivo APK gerado pelo EAS Build.
- **Web:** disponibilizado por meio de um build Expo publicado na Vercel.

Dessa forma, será possível executar e disponibilizar uma versão própria da aplicação, mantendo o backend e o banco de dados sob sua administração e oferecendo acesso ao frontend tanto por dispositivos Android quanto por navegadores Web.