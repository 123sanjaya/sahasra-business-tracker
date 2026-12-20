# Sahasra deployment on an existing DigitalOcean Droplet (without Docker)

This deployment runs Node.js and PostgreSQL directly on the Droplet. The existing Nginx keeps ports 80/443; Sahasra listens only on `127.0.0.1:3101`. The systemd service runs as the dedicated `sahasra` Linux account. Database connections use PostgreSQL local peer authentication, so no database password needs to be stored.

## 1. Install Node.js and PostgreSQL

Run these commands in the Droplet Web Console. NodeSource supplies Node.js 24 because Ubuntu 24.04's default Node package may be below this app's Node.js 20 minimum.

```bash
sudo apt update
sudo apt install -y ca-certificates curl
sudo install -d -m 0755 /etc/apt/keyrings
sudo curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o /etc/apt/keyrings/nodesource.asc
sudo chmod a+r /etc/apt/keyrings/nodesource.asc
echo "deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_24.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list
sudo apt update
sudo apt install -y nodejs postgresql
node --version
npm --version
sudo systemctl enable --now postgresql
```

Do not install Docker. If the machine is under memory pressure, pause before continuing; this Droplet has 1 GB RAM and already runs other sites.

## 2. Create separate app and deployment accounts

The systemd service and PostgreSQL use the non-login `sahasra` account. The separate `sahasra-deploy` account is only for GitHub Actions to upload app files and restart this service.

```bash
sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin sahasra
sudo useradd --create-home --shell /bin/bash sahasra-deploy
sudo usermod -aG sahasra sahasra-deploy
sudo install -d -o root -g root -m 0755 /opt/sahasra
sudo install -d -o sahasra-deploy -g sahasra -m 2775 /opt/sahasra/app
sudo -u postgres createuser --no-createdb --no-superuser --no-createrole sahasra
sudo -u postgres createdb --owner=sahasra sahasra
sudo install -d -m 0700 -o root -g root /etc/sahasra
```

These are one-time commands. If an account or database already exists, stop and inspect before re-running the corresponding command.

## 3. Add the private runtime configuration

Create a private runtime environment file:

```bash
sudo nano /etc/sahasra/sahasra.env
sudo chown root:root /etc/sahasra/sahasra.env
sudo chmod 0600 /etc/sahasra/sahasra.env
```

Enter these values, replacing the bootstrap password with a unique one of at least 12 characters:

```ini
NODE_ENV=production
PORT=3101
PGHOST=/var/run/postgresql
PGPORT=5432
PGDATABASE=sahasra
PGUSER=sahasra
BOOTSTRAP_OWNER_USERNAME=owner
BOOTSTRAP_OWNER_PASSWORD=replace-this-with-a-unique-password
APP_ORIGIN=https://sahasra.drylanka.lk
COOKIE_SECURE=true
```

Keep the file root-only; never commit or share it.

## 4. Set up GitHub Actions SSH deployment

The repository includes `.github/workflows/deploy.yml`. It uploads app files into `/opt/sahasra/app`, installs production npm dependencies, restarts only the Sahasra service, then checks its local health endpoint.

1. Generate a dedicated key on your own computer (not in chat):

   ```bash
   ssh-keygen -t ed25519 -C "github-actions-sahasra" -f ~/.ssh/sahasra_deploy
   ```

   Press Enter twice if it asks for a passphrase; GitHub Actions protects this key as a repository secret.

2. Add the **public** key (`sahasra_deploy.pub`) to `/home/sahasra-deploy/.ssh/authorized_keys` on the Droplet:

   ```bash
   sudo install -d -o sahasra-deploy -g sahasra-deploy -m 0700 /home/sahasra-deploy/.ssh
   sudo nano /home/sahasra-deploy/.ssh/authorized_keys
   sudo chown sahasra-deploy:sahasra-deploy /home/sahasra-deploy/.ssh/authorized_keys
   sudo chmod 0600 /home/sahasra-deploy/.ssh/authorized_keys
   ```

   Paste only the public key in `authorized_keys`.
3. Give this deploy account permission to restart only this service:

   ```bash
   echo 'sahasra-deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart sahasra' | sudo tee /etc/sudoers.d/sahasra-restart
   sudo chmod 0440 /etc/sudoers.d/sahasra-restart
   sudo visudo -cf /etc/sudoers.d/sahasra-restart
   ```

4. Verify the SSH host key before trusting it. In the Droplet console, run:

   ```bash
   sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
   ```

   On your computer, compare that fingerprint with:

   ```bash
   ssh-keyscan -t ed25519 165.22.217.110 2>/dev/null | ssh-keygen -lf -
   ```

   Only if the fingerprints match, save `ssh-keyscan -H 165.22.217.110` output for the GitHub `DROPLET_KNOWN_HOSTS` secret.
5. In GitHub, open the repository's **Settings → Secrets and variables → Actions → New repository secret** and add:
   - `DROPLET_HOST`: `165.22.217.110`
   - `DROPLET_USER`: `sahasra-deploy`
   - `DROPLET_SSH_KEY`: contents of the private key file `sahasra_deploy` (never the `.pub` file)
   - `DROPLET_KNOWN_HOSTS`: verified `ssh-keyscan -H` output

Never paste the private key into chat or commit it. The workflow deploys pushes to the `main` branch; use **Actions → Deploy Sahasra → Run workflow** for a manual deploy. If the repository's default branch is not `main`, update the workflow branch before the first deployment.

## 5. Install and start the systemd service

After the GitHub deployment has uploaded the code, install the service file and start it:

```bash
sudo install -o root -g root -m 0644 /opt/sahasra/app/deploy/sahasra.service.example /etc/systemd/system/sahasra.service
sudo systemctl daemon-reload
sudo systemctl enable --now sahasra
sudo systemctl status sahasra --no-pager
curl --fail http://127.0.0.1:3101/healthz
```

If GitHub deployment is not ready yet, the first upload can be made from your computer with `rsync`; do not run the service before creating `/etc/sahasra/sahasra.env`.

## 6. Add the Nginx subdomain without changing existing sites

Check that DNS has an A record for `sahasra.drylanka.lk` pointing to `165.22.217.110`. Add this as a new Nginx site; do not replace existing site files:

```bash
sudo install -o root -g root -m 0644 /opt/sahasra/app/deploy/nginx-sahasra.conf.example /etc/nginx/sites-available/sahasra
sudo ln -s /etc/nginx/sites-available/sahasra /etc/nginx/sites-enabled/sahasra
sudo nginx -t
sudo systemctl reload nginx
```

The example listens on port 80 and proxies only this hostname to `127.0.0.1:3101`. Enable HTTPS for this subdomain with the Droplet's existing certificate workflow, then verify the site and sign in. The first owner is created from the runtime environment; change the initial password in account management.

## Move existing browser data to the hosted system

Browser `localStorage` is not uploaded automatically. In the existing app, open **කළමනාකරණය** and download a backup JSON. After the hosted app is available, sign in as owner and import the file. Import replaces the initial cloud records, so keep another copy and verify the data after import.

## Backups and updates

Create a database backup:

```bash
sudo -u postgres pg_dump sahasra > "sahasra-$(date +%F).sql"
```

Copy database backups off the Droplet as well. Push app changes to GitHub's `main` branch to deploy; or run the workflow manually from GitHub Actions. PostgreSQL data stays in the server database and is not deleted by app deployments.

## Local development

Install Node.js 20+ and PostgreSQL, set the `PG*`, bootstrap-owner, and `APP_ORIGIN` environment variables, then run:

```bash
npm install
npm run dev
```

For local development, set `APP_ORIGIN=http://localhost:3000` and `COOKIE_SECURE=false`.
