/* PipelinePass error library: real CI/CD and Kubernetes failures, their cause and the fix.
   Each entry: slug, area (groups the index page), title (the message people see), match (regexes tried against a pasted log),
   where, cause, fix (paragraphs; lines starting with "$ " are shown as commands), handled (PipelinePass output avoids it). */
(function (root) {
  'use strict';
  const E = [
    {
      slug: 'cannot-connect-to-docker-daemon',
      area: 'GitLab CI',
      title: 'Cannot connect to the Docker daemon at tcp://docker:2375. Is the docker daemon running?',
      match: ['cannot connect to the docker daemon', 'docker:2375', 'docker:2376.*(refused|no such host)', 'error during connect'],
      where: 'GitLab CI with Docker-in-Docker',
      cause: 'The build job can\'t reach the docker:dind service. Either the runner isn\'t privileged (dind can\'t start), or the client and the dind service disagree about TLS: dind 19.03+ serves TLS on port 2376 when DOCKER_TLS_CERTDIR is set, while the client still talks plain HTTP to 2375.',
      fix: ['Set DOCKER_TLS_CERTDIR: "/certs" on the job and use matching docker and docker-dind versions (for example docker:27 with docker:27-dind). GitLab.com shared runners are already privileged.',
        'On a self-hosted runner, enable privileged mode in config.toml under [runners.docker]:',
        '$ privileged = true',
        'Then restart the runner.'],
      handled: true
    },
    {
      slug: 'imagepullbackoff',
      area: 'Kubernetes',
      title: 'ImagePullBackOff / ErrImagePull',
      match: ['imagepullbackoff', 'errimagepull', 'failed to pull image', 'pull access denied', 'unauthorized: authentication required', 'manifest unknown'],
      where: 'Kubernetes',
      cause: 'The kubelet can\'t pull the image. The usual reasons: the registry is private and the pod has no imagePullSecret in its namespace, the tag doesn\'t exist (a typo or a push that failed), or the node can\'t reach the registry.',
      fix: ['Read the exact reason in the pod events:',
        '$ kubectl -n <namespace> describe pod <pod>',
        '"unauthorized" or "pull access denied" means credentials: create a pull secret in the same namespace and reference it in the pod spec (imagePullSecrets).',
        '$ kubectl -n <namespace> create secret docker-registry regcred --docker-server=<registry> --docker-username=<user> --docker-password=<token>',
        '"manifest unknown" or "not found" means the tag is wrong. Deploy the tag your pipeline actually pushed, such as the commit SHA.'],
      handled: true
    },
    {
      slug: 'runasnonroot-non-numeric-user',
      area: 'Kubernetes',
      title: 'container has runAsNonRoot and image has non-numeric user (node), cannot verify user is non-root',
      match: ['non-numeric user', 'cannot verify user is non-root', 'createcontainerconfigerror.*nonroot'],
      where: 'Kubernetes',
      cause: 'The pod sets securityContext.runAsNonRoot: true, but the image\'s USER is a name like "node" or "app". The kubelet can\'t tell whether a name maps to UID 0, so it refuses to start the container.',
      fix: ['Use a numeric UID in the Dockerfile, for example:',
        '$ USER 1000',
        'Or set runAsUser in the pod\'s securityContext. The official node images use UID 1000 for "node".'],
      handled: true
    },
    {
      slug: 'runasnonroot-image-will-run-as-root',
      area: 'Kubernetes',
      title: 'container has runAsNonRoot and image will run as root',
      match: ['image will run as root', 'runasnonroot and image will run as root'],
      where: 'Kubernetes',
      cause: 'The image has no USER instruction, so it runs as root, and the pod forbids that.',
      fix: ['Create an unprivileged user in the Dockerfile and switch to it with a numeric UID:',
        '$ RUN useradd --create-home --uid 10001 app',
        '$ USER 10001',
        'Make sure files the app writes to are owned by that user.'],
      handled: true
    },
    {
      slug: 'npm-ci-requires-package-lock',
      area: 'Node.js',
      title: 'The `npm ci` command can only install with an existing package-lock.json',
      match: ['npm ci.*can only install', 'existing package-lock\\.json', 'package\\.json and package-lock\\.json.*in sync', 'npm-shrinkwrap', 'missing: \\S+ from lock file'],
      where: 'Any CI running Node.js',
      cause: 'npm ci installs exactly what the lockfile says. With no package-lock.json in the repository, or one that doesn\'t match package.json, it stops instead of guessing. "Missing: <package> from lock file" while npm install works on your machine usually means a different npm: a newer one (npm 11, with Node.js 24) also checks the optional and peer dependencies an older npm left out of the lockfile.',
      fix: ['Generate the lockfile locally, commit it, and keep it in sync whenever dependencies change:',
        '$ npm install',
        '$ git add package-lock.json && git commit -m "Add lockfile"',
        'If it only fails in CI, update the lockfile with the npm your CI and image use (npm 11 for Node.js 24), then commit it:',
        '$ npx npm@11 install --package-lock-only'],
      handled: false
    },
    {
      slug: 'copy-node-modules-not-found',
      area: 'Docker',
      title: 'COPY --from=deps /app/node_modules: "/app/node_modules": not found',
      match: ['/node_modules.*not found', 'failed to calculate checksum.*node_modules'],
      where: 'Docker multi-stage builds',
      cause: 'npm ci --omit=dev creates no node_modules folder when the app has no runtime dependencies, so the later COPY of that folder has nothing to copy.',
      fix: ['Create the folder in the install stage so it always exists:',
        '$ RUN npm ci --omit=dev && mkdir -p node_modules'],
      handled: true
    },
    {
      slug: 'pytest-exit-code-5',
      area: 'Python',
      title: 'pytest: no tests ran (exit code 5)',
      match: ['no tests ran', 'exit code 5\\b', 'collected 0 items'],
      where: 'Any CI running Python',
      cause: 'pytest exits with code 5 when it collects no tests. CI treats any non-zero code as a failure, so a new repository with no tests yet goes red.',
      fix: ['Treat "no tests" as success until you have tests:',
        '$ pytest || [ $? -eq 5 ]',
        'Or add one test file named test_*.py.'],
      handled: true
    },
    {
      slug: 'repository-name-must-be-lowercase',
      area: 'Docker',
      title: 'invalid reference format: repository name must be lowercase',
      match: ['repository name must be lowercase', 'invalid reference format'],
      where: 'docker build / push, often with ghcr.io',
      cause: 'Image names can\'t contain uppercase letters. On GitHub, building the name from ${{ github.repository }} breaks when the owner or repository has capitals.',
      fix: ['Lowercase the name in the shell before using it:',
        '$ echo "IMAGE=ghcr.io/${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"'],
      handled: true
    },
    {
      slug: 'trivy-toomanyrequests',
      area: 'Trivy',
      title: 'Trivy: failed to download vulnerability DB: TOOMANYREQUESTS',
      match: ['trivy.*toomanyrequests', 'toomanyrequests.*trivy', 'failed to download.*(vulnerability )?db', 'db download error', 'trivy-db.*rate'],
      where: 'Trivy in any CI',
      cause: 'Trivy downloads its vulnerability database from ghcr.io by default, and that endpoint rate-limits busy shared CI IP addresses.',
      fix: ['Point Trivy at a mirror:',
        '$ trivy image --db-repository public.ecr.aws/aquasecurity/trivy-db --java-db-repository public.ecr.aws/aquasecurity/trivy-java-db <image>',
        'For heavy use, cache the database between jobs as well.'],
      handled: true
    },
    {
      slug: 'helm-another-operation-in-progress',
      area: 'Helm',
      title: 'Error: UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress',
      match: ['another operation \\(install/upgrade/rollback\\) is in progress', 'another operation.*in progress', 'pending-upgrade', 'pending-install'],
      where: 'Helm',
      cause: 'A previous helm upgrade was interrupted (a cancelled CI job, two deploys at once, a timeout) and left the release in a pending state. Helm refuses to touch it until that is resolved.',
      fix: ['Check the release history and roll back to the last good revision:',
        '$ helm -n <namespace> history <release>',
        '$ helm -n <namespace> rollback <release> <last-deployed-revision>',
        'To prevent it, allow only one deploy per environment at a time (GitLab resource_group, a GitHub concurrency group) and never cancel a running deploy job.'],
      handled: true
    },
    {
      slug: 'helm-has-no-deployed-releases',
      area: 'Helm',
      title: 'Error: UPGRADE FAILED: "<release>" has no deployed releases',
      match: ['has no deployed releases'],
      where: 'Helm',
      cause: 'The very first install of the release failed, so there\'s no successful revision for an upgrade to build on.',
      fix: ['Delete the failed release and install again:',
        '$ helm -n <namespace> uninstall <release>',
        'helm upgrade --install --atomic avoids this in future: a failed first install is removed automatically.'],
      handled: true
    },
    {
      slug: 'readiness-probe-connection-refused',
      area: 'Kubernetes',
      title: 'Readiness probe failed: dial tcp <ip>:<port>: connect: connection refused',
      match: ['probe failed.*connection refused', 'readiness probe failed', 'liveness probe failed', 'connect: connection refused'],
      where: 'Kubernetes',
      cause: 'Nothing is listening where the probe checks. Most often the app listens on 127.0.0.1 or localhost instead of 0.0.0.0, listens on a different port than containerPort, or is still starting up.',
      fix: ['Make the server bind 0.0.0.0 and the port from the PORT environment variable, and make sure containerPort matches.',
        'For slow starters (JVM apps), raise initialDelaySeconds or add a startupProbe.',
        '$ kubectl -n <namespace> logs <pod>'],
      handled: true
    },
    {
      slug: 'oomkilled-exit-137',
      area: 'Kubernetes',
      title: 'OOMKilled (exit code 137)',
      match: ['oomkilled', 'exit code 137', 'exitcode: 137', '(?<!heap )out of memory'],
      where: 'Kubernetes and Docker',
      cause: 'The container used more memory than its limit and the kernel killed it. Older or misconfigured JVMs are the classic case: they size the heap from the node\'s memory, not the container limit.',
      fix: ['Size the JVM to the container and give it a realistic limit:',
        '$ JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75"',
        'Then check real usage with kubectl top pod and set the memory limit about 30% above it.'],
      handled: true
    },
    {
      slug: 'exec-format-error',
      area: 'Docker',
      title: 'exec /usr/local/bin/docker-entrypoint.sh: exec format error',
      match: ['exec format error'],
      where: 'Kubernetes and Docker',
      cause: 'The image was built for a different CPU architecture than the node, typically on an Apple Silicon Mac (arm64) and run on amd64 nodes.',
      fix: ['Build for the target platform:',
        '$ docker buildx build --platform linux/amd64 -t <image> --push .',
        'Building in CI on amd64 runners avoids it altogether.'],
      handled: false
    },
    {
      slug: 'go-binary-no-such-file-or-directory',
      area: 'Go',
      title: 'exec /app: no such file or directory (Go binary on Alpine or distroless)',
      match: ['exec /app: no such file or directory', 'exec .*: no such file or directory'],
      where: 'Docker with Go',
      cause: 'The binary was built with CGO enabled and links against glibc, which minimal images like Alpine and distroless static don\'t have. The "file" that\'s missing is the dynamic loader, not your binary.',
      fix: ['Build a static binary:',
        '$ CGO_ENABLED=0 go build -o /out/app .'],
      handled: true
    },
    {
      slug: 'jenkins-stage-skipped-when-branch',
      area: 'Jenkins',
      title: 'Jenkins: Stage "Deploy" skipped due to when conditional',
      match: ['skipped due to when conditional'],
      where: 'Jenkins declarative pipelines',
      cause: 'when { branch \'main\' } only works in Multibranch Pipeline jobs, where Jenkins knows the branch name. In a plain Pipeline job BRANCH_NAME is unset, so the condition is always false.',
      fix: ['Create the job as a Multibranch Pipeline, or compare GIT_BRANCH instead:',
        '$ when { expression { env.GIT_BRANCH == \'origin/main\' } }'],
      handled: true
    },
    {
      slug: 'bitbucket-docker-exceeded-memory',
      area: 'Bitbucket Pipelines',
      title: 'Bitbucket: Container \'docker\' exceeded memory limit',
      match: ["container 'docker' exceeded memory limit", 'exceeded memory limit'],
      where: 'Bitbucket Pipelines',
      cause: 'The Docker service gets 1 GB by default. Builds that compile inside docker build (Maven, Gradle, large npm installs) need more.',
      fix: ['Double the step size and give the Docker service more memory:',
        '$ size: 2x',
        '$ definitions: services: docker: memory: 3072'],
      handled: true
    },
    {
      slug: 'bitbucket-volume-not-allowed',
      area: 'Bitbucket Pipelines',
      title: 'Bitbucket: authorization denied by plugin pipelines: -v only supports $BITBUCKET_CLONE_DIR and its subdirectories',
      match: ['authorization denied by plugin pipelines', 'only supports \\$bitbucket_clone_dir'],
      where: 'Bitbucket Pipelines',
      cause: 'Bitbucket\'s Docker service blocks bind mounts outside the clone directory, including the Docker socket, so tools that mount /var/run/docker.sock can\'t run.',
      fix: ['Save the image to a file and point the tool at it, for example with Trivy:',
        '$ docker save -o image.tar "$IMAGE"',
        '$ trivy image --input image.tar'],
      handled: true
    },
    {
      slug: 'gitlab-identity-verification',
      area: 'GitLab CI',
      title: 'GitLab: Identity verification is required in order to run CI jobs',
      match: ['identity verification is required', 'verify your identity', 'user validation required'],
      where: 'GitLab.com shared runners',
      cause: 'GitLab asks new accounts to verify their identity before they can use free shared runners, to stop crypto-mining abuse.',
      fix: ['Follow the verification prompt in GitLab (phone number or card), then press Run pipeline again. Your own runners aren\'t affected.'],
      handled: false
    },
    {
      slug: 'kubernetes-cluster-unreachable',
      area: 'Kubernetes',
      title: 'Error: Kubernetes cluster unreachable: dial tcp <ip>:443: i/o timeout',
      match: ['kubernetes cluster unreachable', 'dial tcp .*:443: i/o timeout', 'unable to connect to the server'],
      where: 'Helm or kubectl in CI',
      cause: 'The runner can\'t reach the cluster\'s API server. Hosted runners connect over the public internet, so a private-only endpoint (private EKS, GKE or AKS), or an IP allowlist that doesn\'t include the runners, blocks them.',
      fix: ['Run deploy jobs on a self-hosted runner inside the network, or add the runners\' IP ranges to the API server allowlist.',
        'Check from the runner with:',
        '$ kubectl cluster-info'],
      handled: false
    },
    {
      slug: 'kubeconfig-exec-plugin-not-found',
      area: 'Kubernetes',
      title: 'exec: executable aws not found / gke-gcloud-auth-plugin not found',
      match: ['executable aws not found', 'gke-gcloud-auth-plugin', 'exec plugin.*not found', 'getting credentials: exec'],
      where: 'Helm or kubectl in CI',
      cause: 'Kubeconfigs for EKS and GKE call an external program (aws, gke-gcloud-auth-plugin) to get a token. Slim images like alpine/helm don\'t contain it.',
      fix: ['Use a kubeconfig built on a service account token for CI, which needs no plugin:',
        '$ kubectl -n <namespace> create serviceaccount ci-deployer',
        '$ kubectl -n <namespace> create token ci-deployer --duration=8760h',
        'Bind it to a Role that can manage the namespace, or use an image that includes the cloud CLI.'],
      handled: false
    },
    {
      slug: 'helm-forbidden-secrets',
      area: 'Helm',
      title: 'Error: query: failed to query with labels: secrets is forbidden: User cannot list resource "secrets"',
      match: ['secrets is forbidden', 'cannot list resource "secrets"', 'is forbidden: user'],
      where: 'Helm',
      cause: 'Helm 3 stores release history as Secrets in the release namespace. The deploy identity can manage Deployments but not Secrets.',
      fix: ['Grant the CI identity rights to Secrets (and everything the chart creates) in that namespace, for example by binding the built-in admin ClusterRole to it in that namespace:',
        '$ kubectl -n <namespace> create rolebinding ci-deployer --clusterrole=admin --serviceaccount=<namespace>:ci-deployer'],
      handled: false
    },
    {
      slug: 'ghcr-permission-denied-write-package',
      area: 'GitHub Actions',
      title: 'denied: permission_denied: write_package',
      match: ['permission_denied: write_package', 'installation not allowed to create organization package', 'denied: permission_denied'],
      where: 'GitHub Actions pushing to ghcr.io',
      cause: 'The workflow\'s GITHUB_TOKEN has no packages: write permission, or the package already exists and isn\'t linked to this repository.',
      fix: ['Grant the permission in the workflow:',
        '$ permissions: { contents: read, packages: write }',
        'If the package already exists, open its settings on GitHub and give this repository write access under Manage Actions access.'],
      handled: true
    },
    {
      slug: 'hpa-unable-to-get-metrics',
      area: 'Kubernetes',
      title: 'HPA: unable to get metrics for resource cpu: no metrics returned from resource metrics API',
      match: ['unable to get metrics for resource', 'failed to get cpu utilization', 'missing request for cpu', 'no metrics returned'],
      where: 'Kubernetes autoscaling',
      cause: 'The HorizontalPodAutoscaler can\'t compute CPU utilisation: metrics-server isn\'t installed, or the containers have no CPU request to compare against.',
      fix: ['Install metrics-server if kubectl top pods fails:',
        '$ kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml',
        'And give every container a CPU request in resources.requests.'],
      handled: true
    },
    {
      slug: 'go-stdlib-critical-cve',
      area: 'Trivy',
      title: 'Trivy: stdlib CRITICAL vulnerability in an end-of-life Go version',
      match: ['stdlib.*critical', 'critical.*stdlib'],
      where: 'Trivy scans of Go images',
      cause: 'The binary was built with a Go release that no longer gets security fixes. Trivy reports CVEs in the standard library that are only fixed in supported releases.',
      fix: ['Build with a supported Go version (the two newest releases), for example:',
        '$ FROM golang:1.26 AS build'],
      handled: true
    },
    {
      slug: "github-actions-resource-not-accessible-by-integration",
      area: "GitHub Actions",
      title: "HttpError: Resource not accessible by integration",
      match: ["resource not accessible by integration"],
      where: "GitHub Actions calling the GitHub API",
      cause: "The workflow's GITHUB_TOKEN doesn't have the permission the step needs. Repositories and organizations created recently give the token read-only access by default, and pull requests from forks always get a read-only token.",
      fix: ["Grant exactly what the job needs at the top of the workflow or on the job, for example to comment on pull requests and create releases:", "$ permissions: { contents: write, pull-requests: write }", "The permission names are listed in the error's documentation link; issues, checks, packages, deployments and id-token are the usual ones.", "For pull requests from forks, the token stays read-only on purpose. Do the write step in a separate workflow that runs on workflow_run or pull_request_target, and never check out and run the fork's code there."],
      handled: false
    },
    {
      slug: "github-actions-bot-permission-denied-push",
      area: "GitHub Actions",
      title: "remote: Permission to owner/repo.git denied to github-actions[bot]",
      match: ["denied to github-actions\\[bot\\]", "permission to .*\\.git denied to"],
      where: "GitHub Actions pushing commits or tags",
      cause: "A step runs git push with the workflow's GITHUB_TOKEN, but the token only has read access to the repository contents.",
      fix: ["Give the job write access to contents:", "$ permissions: { contents: write }", "If the branch is protected, the bot also has to be allowed to push there (or push to a new branch and open a pull request instead). Pushes made with GITHUB_TOKEN never start another workflow run; use a GitHub App token if they must."],
      handled: false
    },
    {
      slug: "github-actions-unable-to-resolve-action",
      area: "GitHub Actions",
      title: "Unable to resolve action `owner/action@v9`, unable to find version `v9`",
      match: ["unable to resolve action", "unable to find version"],
      where: "GitHub Actions",
      cause: "The version after @ doesn't exist for that action: a typo, a major version that was never released, or a tag or branch that was deleted. It also happens when the action lives in a private repository the workflow can't read.",
      fix: ["Check the action's releases page for the tags that exist and use one of them, ideally pinned to the full commit SHA with the version in a comment:", "$ uses: actions/checkout@<full 40-character commit SHA of the release> # v4", "For an action in a private repository of your organization, allow access under that repository's Settings → Actions → General → Access."],
      handled: false
    },
    {
      slug: "github-actions-unable-to-reserve-cache",
      area: "GitHub Actions",
      title: "Failed to save: Unable to reserve cache with key ..., another job may be creating this cache",
      match: ["unable to reserve cache", "another job may be creating this cache", "cache entry .* already exists"],
      where: "GitHub Actions caching",
      cause: "Cache keys are immutable: once a key is saved it is never overwritten. Parallel jobs (a matrix) or re-runs that compute the same key race to save it, and every job but the first gets this warning. The job itself still passes.",
      fix: ["Make the key unique per job where the contents differ, and hash the lockfile so the key changes when dependencies change:", "$ key: ${{ runner.os }}-${{ matrix.node }}-npm-${{ hashFiles('**/package-lock.json') }}", "If every job builds the same cache, it's safe to ignore. The setup-node, setup-python and setup-go actions have a cache input that handles keys for you."],
      handled: false
    },
    {
      slug: "github-actions-username-and-password-required",
      area: "GitHub Actions",
      title: "Error: Username and password required",
      match: ["username and password required"],
      where: "GitHub Actions with docker/login-action",
      cause: "docker/login-action got an empty username or password. Either the secret isn't set (or is named differently), or the run comes from a pull request opened from a fork or by Dependabot, which get no repository secrets.",
      fix: ["Check the secret names under Settings → Secrets and variables → Actions match the workflow exactly (they are case-sensitive).", "For forks and Dependabot, skip the login and push on pull requests and only build:", "$ if: github.event_name != 'pull_request'", "Dependabot runs read secrets from a separate store: Settings → Secrets and variables → Dependabot."],
      handled: false
    },
    {
      slug: "github-actions-exceeded-maximum-execution-time",
      area: "GitHub Actions",
      title: "The job running on runner ... has exceeded the maximum execution time of 360 minutes",
      match: ["exceeded the maximum execution time", "the job was canceled because .* timed out"],
      where: "GitHub Actions",
      cause: "A job on a GitHub-hosted runner may run for at most 6 hours, or less if timeout-minutes is set. Usually something is waiting for input that never comes (an interactive prompt, a deploy with --wait on a broken release) or a test hangs.",
      fix: ["Set a realistic limit so a stuck job fails fast instead of burning 6 hours:", "$ timeout-minutes: 20", "Make every command non-interactive (apt-get -y, npm ci, CI=true) and give waiting steps their own timeout, for example helm upgrade --wait --timeout 5m."],
      handled: false
    },
    {
      slug: "github-actions-unrecognized-named-value-secrets",
      area: "GitHub Actions",
      title: "Invalid workflow file: Unrecognized named-value: 'secrets'",
      match: ["unrecognized named-value: 'secrets'", "unrecognized named-value"],
      where: "GitHub Actions workflow syntax",
      cause: "The secrets context isn't available everywhere, most commonly not in a job- or step-level if: condition. GitHub rejects the whole workflow file before anything runs.",
      fix: ["Expose the secret as an environment variable and test that instead:", "$ env: { HAS_TOKEN: \"${{ secrets.DEPLOY_TOKEN != '' }}\" }", "$ if: env.HAS_TOKEN == 'true'", "The same message with another name (for example env at job level, or matrix outside strategy) means that context isn't allowed in that spot; GitHub's \"Contexts\" documentation has the table of where each one works."],
      handled: false
    },
    {
      slug: "github-actions-oidc-id-token-write",
      area: "GitHub Actions",
      title: "Error: Could not fetch an OIDC token. Did you forget to add id-token: write to your workflow permissions?",
      match: ["could not fetch an oidc token", "id-token: write", "unable to get actions_id_token_request_url", "actions_id_token_request_url"],
      where: "GitHub Actions logging in to AWS, Google Cloud or Azure with OIDC",
      cause: "Keyless cloud logins exchange a short-lived GitHub OIDC token, and a job only gets one when it is allowed to request it.",
      fix: ["Add the permission to the job (and keep contents: read, which setting permissions otherwise removes):", "$ permissions: { id-token: write, contents: read }", "If the token is issued but the cloud rejects it (\"Not authorized to perform sts:AssumeRoleWithWebIdentity\"), the trust policy's subject doesn't match: check the repository, branch or environment in its sub condition."],
      handled: false
    },
    {
      slug: "github-actions-set-output-deprecated",
      area: "GitHub Actions",
      title: "The `set-output` command is deprecated and will be disabled soon",
      match: ["`?set-output`? command is deprecated", "`?save-state`? command is deprecated", "::set-output"],
      where: "GitHub Actions",
      cause: "The ::set-output and ::save-state log commands were replaced by files whose paths GitHub provides in environment variables. Old actions and scripts still print them.",
      fix: ["Write outputs to the GITHUB_OUTPUT file instead:", "$ echo \"version=1.2.3\" >> \"$GITHUB_OUTPUT\"", "If the warning comes from an action you use, update it to a current major version."],
      handled: false
    },
    {
      slug: "github-actions-refusing-workflows-permission",
      area: "GitHub Actions",
      title: "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission",
      match: ["without `?workflows?`? (permission|scope)", "refusing to allow (a github app|an oauth app|a personal access token) to create or update workflow"],
      where: "Pushing workflow files from CI or with a token",
      cause: "Changing files under .github/workflows needs an extra permission, because a workflow can access secrets. GITHUB_TOKEN never has it; personal access tokens and apps need it granted explicitly.",
      fix: ["Push workflow changes yourself, or use a token that has the right:", "Classic personal access token: the workflow scope. Fine-grained token or GitHub App: Workflows → Read and write.", "If a bot only needs to push other files, make sure it doesn't touch .github/workflows (for example by excluding it from a generated commit)."],
      handled: false
    },
    {
      slug: "gitlab-job-stuck-no-runners",
      area: "GitLab CI",
      title: "This job is stuck because the project doesn't have any runners online assigned to it",
      match: ["this job is stuck because", "doesn't have any runners online", "no active runners", "runners online assigned"],
      where: "GitLab CI",
      cause: "No runner can pick the job up: shared runners are disabled for the project, the project's own runners are offline, or the job's tags don't match any runner's tags.",
      fix: ["Settings → CI/CD → Runners: turn on instance (shared) runners, or check that your project runner is online (gitlab-runner status on its host).", "If the job has tags:, every tag must be on one runner. Remove tags the runners don't have, or add them to the runner.", "On GitLab.com, new accounts may first need identity verification before shared runners take jobs."],
      handled: false
    },
    {
      slug: "gitlab-at-least-one-visible-job",
      area: "GitLab CI",
      title: "jobs config should contain at least one visible job",
      match: ["should contain at least one visible job", "this gitlab ci configuration is invalid"],
      where: "GitLab CI configuration",
      cause: "Every job in .gitlab-ci.yml is hidden (its name starts with a dot, so it's only a template) or excluded by rules, or the file has no jobs at all, often because of wrong indentation.",
      fix: ["Check the file in Build → Pipeline editor, which validates it and shows the merged result of include: files.", "A job is any top-level key that isn't a keyword like stages, variables or default, and doesn't start with a dot. Make sure at least one has a script: and no rules that always exclude it."],
      handled: false
    },
    {
      slug: "gitlab-artifacts-413-too-large",
      area: "GitLab CI",
      title: "ERROR: Uploading artifacts as \"archive\" to coordinator... 413 Request Entity Too Large",
      match: ["413 request entity too large", "uploading artifacts.*too large", "artifacts.*too large archive"],
      where: "GitLab CI artifacts",
      cause: "The artifact archive is bigger than the instance allows (GitLab.com's limit depends on the plan; self-managed instances default to 100 MB). Uploading node_modules, build caches or whole folders is the usual cause.",
      fix: ["Upload only what later jobs or people need, and let them expire:", "$ artifacts: { paths: [dist/], expire_in: 1 week }", "Use cache: for dependencies instead of artifacts. On a self-managed instance an admin can raise the limit under Admin → Settings → CI/CD."],
      handled: false
    },
    {
      slug: "gitlab-ci-job-token-403",
      area: "GitLab CI",
      title: "fatal: unable to access 'https://gitlab-ci-token:[MASKED]@gitlab.com/...': The requested URL returned error: 403",
      match: ["gitlab-ci-token.*returned error: 403", "gitlab-ci-token.*403", "ci_job_token.*(403|forbidden|not allowed)"],
      where: "GitLab CI cloning or calling another project",
      cause: "CI_JOB_TOKEN can only reach other projects that have allowed this project in their job token allowlist, and the user who started the pipeline must have access to them.",
      fix: ["In the project being accessed: Settings → CI/CD → Job token permissions → add the calling project to the allowlist.", "Make sure the person or bot that triggers the pipeline is a member of that project with at least Reporter (to clone) or the role the API call needs."],
      handled: false
    },
    {
      slug: "gitlab-artifacts-no-matching-files",
      area: "GitLab CI",
      title: "WARNING: dist/: no matching files. Ensure that the artifact path is relative to the working directory",
      match: ["no matching files\\. ensure that the artifact path is relative", "no matching files"],
      where: "GitLab CI artifacts",
      cause: "The paths under artifacts: don't exist when the job ends: the build wrote somewhere else, the path is absolute, or an earlier command failed silently. Later jobs then fail because the files they expect are missing.",
      fix: ["Print what the job produced before it ends, to compare with the configured path:", "$ ls -la \"$CI_PROJECT_DIR\" dist/", "Artifact paths are relative to $CI_PROJECT_DIR and can't point outside it. Copy files there if the tool writes them elsewhere."],
      handled: false
    },
    {
      slug: "gitlab-not-allowed-to-push-job-token",
      area: "GitLab CI",
      title: "remote: You are not allowed to push code to this project.",
      match: ["you are not allowed to push code to this project", "not allowed to push code"],
      where: "GitLab CI pushing commits or tags",
      cause: "A job tried git push with CI_JOB_TOKEN, which can't push to repositories unless that has been turned on, or with a token whose role isn't allowed to push to the (protected) branch.",
      fix: ["Create a project access token with the write_repository scope and the Developer or Maintainer role, store it as a masked CI/CD variable, and push with it:", "$ git push \"https://oauth2:${PUSH_TOKEN}@${CI_SERVER_HOST}/${CI_PROJECT_PATH}.git\" HEAD:main", "For protected branches, allow that role to push under Settings → Repository → Protected branches. Add [skip ci] to the commit message if the push shouldn't start another pipeline."],
      handled: false
    },
    {
      slug: "gitlab-job-execution-took-longer",
      area: "GitLab CI",
      title: "ERROR: Job failed: execution took longer than 1h0m0s seconds",
      match: ["execution took longer than", "job failed: execution took longer"],
      where: "GitLab CI",
      cause: "The job hit its timeout: the project default (1 hour), the runner's maximum or the job's own timeout:. Usually something waits for input or a network call hangs.",
      fix: ["Find the step that hangs (the log stops there) and make it non-interactive or give it its own timeout.", "If the job is genuinely long, raise the limit for that job only:", "$ timeout: 2h", "A runner's maximum job timeout overrides anything higher in the project or job."],
      handled: false
    },
    {
      slug: "jenkins-docker-not-found",
      area: "Jenkins",
      title: "docker: not found (script returned exit code 127)",
      match: ["docker: not found", "docker: command not found", "docker.*: not found"],
      where: "Jenkins agents",
      cause: "The stage runs on an agent that has no Docker CLI, or the Jenkins user's PATH doesn't include it. Jenkins controllers and many agent images ship without Docker.",
      fix: ["Run Docker stages on an agent that has it, selected by label:", "$ agent { label 'docker' }", "Install the Docker CLI on that agent and add the jenkins user to the docker group (then restart the agent). On Kubernetes agents, use a pod template with a docker:dind or kaniko container instead."],
      handled: false
    },
    {
      slug: "jenkins-scripts-not-permitted",
      area: "Jenkins",
      title: "org.jenkinsci.plugins.scriptsecurity.sandbox.RejectedAccessException: Scripts not permitted to use method ...",
      match: ["scripts not permitted to use", "rejectedaccessexception"],
      where: "Jenkins pipelines (script security sandbox)",
      cause: "Pipeline Groovy runs in a sandbox, and the script called a method that an administrator hasn't approved.",
      fix: ["An administrator can approve the exact signature under Manage Jenkins → In-process Script Approval. Only approve methods you understand: some let any pipeline author run arbitrary code on the controller.", "Often there's a sandbox-safe way instead, such as readJSON (Pipeline Utility Steps) instead of JsonSlurper, or a sh step instead of Groovy file and process APIs."],
      handled: false
    },
    {
      slug: "jenkins-no-such-dsl-method",
      area: "Jenkins",
      title: "java.lang.NoSuchMethodError: No such DSL method 'dockerBuild' found among steps",
      match: ["no such dsl method", "nosuchmethoderror: no such dsl method"],
      where: "Jenkins pipelines",
      cause: "The Jenkinsfile calls a step that no installed plugin provides: a typo, a plugin that isn't installed (for example Docker Pipeline, Pipeline Utility Steps or Kubernetes CLI), or a step from a shared library that isn't loaded.",
      fix: ["Install the plugin that provides the step (its name is in the step's documentation), or check the spelling against the list printed after the error.", "For shared library steps, load the library at the top of the Jenkinsfile:", "$ @Library('my-shared-library') _"],
      handled: false
    },
    {
      slug: "jenkins-could-not-find-credentials",
      area: "Jenkins",
      title: "ERROR: Could not find credentials matching registry-creds",
      match: ["could not find credentials matching", "credentialnotfoundexception", "credentials .* could not be found"],
      where: "Jenkins credentials",
      cause: "The credentials ID used in the Jenkinsfile doesn't exist in a scope the job can see: it's misspelled, stored in another folder, or saved under a different ID than its description.",
      fix: ["Check the ID (not the description) under Manage Jenkins → Credentials, and that it is global or in the job's folder.", "Use the matching binding for its type, for example a username/password credential:", "$ withCredentials([usernamePassword(credentialsId: 'registry-creds', usernameVariable: 'U', passwordVariable: 'P')]) { ... }"],
      handled: false
    },
    {
      slug: "jenkins-expected-a-step",
      area: "Jenkins",
      title: "WorkflowScript: 14: Expected a step @ line 14, column 9.",
      match: ["expected a step", "workflowscript: \\d+: "],
      where: "Jenkins declarative pipelines",
      cause: "Declarative syntax only allows steps inside steps { }. Groovy code like variable definitions, if statements or loops has to be wrapped in a script { } block.",
      fix: ["Wrap the Groovy in script:", "$ steps { script { if (env.BRANCH_NAME == 'main') { sh 'make deploy' } } }", "Validate a Jenkinsfile before pushing with the Pipeline Linter (Jenkins CLI declarative-linter or the HTTP endpoint /pipeline-model-converter/validate)."],
      handled: false
    },
    {
      slug: "jenkins-no-nodes-with-label",
      area: "Jenkins",
      title: "There are no nodes with the label 'docker'",
      match: ["there are no nodes with the label", "waiting for next available executor on"],
      where: "Jenkins agents",
      cause: "No agent has that label, or the agents that have it are offline or busy, so the build waits forever.",
      fix: ["Check Manage Jenkins → Nodes: give an online agent the label (labels are space-separated and case-sensitive), or change the label in the Jenkinsfile to one that exists.", "For cloud agents (Kubernetes, EC2), check that the cloud configuration's template carries the label and can start."],
      handled: false
    },
    {
      slug: "git-shallow-clone-unknown-revision",
      area: "Git",
      title: "fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree",
      match: ["unknown revision or path not in the working tree", "fatal: no merge base", "shallow update not allowed", "fatal: bad revision"],
      where: "Any CI with a shallow checkout",
      cause: "CI checkouts are shallow (only the latest commit, without other branches), so commands that compare branches or read history (git diff origin/main, git describe, changelog and version tools) can't find what they need.",
      fix: ["Fetch full history where it's needed. GitHub Actions:", "$ - uses: actions/checkout@v4\n  with: { fetch-depth: 0 }", "GitLab CI:", "$ variables: { GIT_DEPTH: 0 }", "Or fetch just the branch you compare against:", "$ git fetch origin main --depth=50"],
      handled: false
    },
    {
      slug: "git-host-key-verification-failed",
      area: "Git",
      title: "Host key verification failed. fatal: Could not read from remote repository.",
      match: ["host key verification failed", "no ecdsa host key is known", "no ed25519 host key is known"],
      where: "Git over SSH in CI",
      cause: "SSH refuses to connect to a server whose key isn't in known_hosts, and a CI runner starts with an empty one. It's not a problem with your deploy key.",
      fix: ["Add the server's key before cloning, ideally a value you checked and stored as a variable:", "$ mkdir -p ~/.ssh && echo \"$SSH_KNOWN_HOSTS\" >> ~/.ssh/known_hosts", "To create that value once (then compare the fingerprint with the one the host publishes):", "$ ssh-keyscan github.com", "Don't switch StrictHostKeyChecking off: that removes protection against a man in the middle."],
      handled: false
    },
    {
      slug: "git-src-refspec-does-not-match",
      area: "Git",
      title: "error: src refspec main does not match any",
      match: ["src refspec .* does not match any"],
      where: "git push in CI or locally",
      cause: "You are pushing a branch that doesn't exist locally: the repository has no commits yet, the branch is called master instead of main, or CI checked out a detached HEAD.",
      fix: ["See what you actually have:", "$ git branch -a && git log --oneline -1", "Commit first if there are no commits, push the branch you have (git push origin HEAD:main pushes the current commit to main), or rename it with git branch -M main."],
      handled: false
    },
    {
      slug: "git-push-rejected-fetch-first",
      area: "Git",
      title: "! [rejected] main -> main (fetch first) Updates were rejected because the remote contains work that you do not have locally",
      match: ["\\[rejected\\].*\\((fetch first|non-fast-forward)\\)", "updates were rejected because"],
      where: "git push from CI jobs",
      cause: "Someone (or another job) pushed to the branch after this checkout, so a push would overwrite their commits. In CI this often happens when parallel jobs each push a version bump or generated file.",
      fix: ["Rebase onto the latest remote branch and push again:", "$ git pull --rebase origin main && git push origin HEAD:main", "If several jobs push, let only one job do it, or serialize them (GitLab resource_group, GitHub Actions concurrency)."],
      handled: false
    },
    {
      slug: "git-password-authentication-removed",
      area: "Git",
      title: "remote: Support for password authentication was removed. Please use a personal access token instead.",
      match: ["support for password authentication was removed", "invalid username or password.*github"],
      where: "Git over HTTPS to GitHub",
      cause: "GitHub no longer accepts account passwords for git over HTTPS.",
      fix: ["Use a token as the password: a fine-grained personal access token with Contents read (or write to push), or in Actions the built-in token:", "$ git clone \"https://x-access-token:${GITHUB_TOKEN}@github.com/owner/repo.git\"", "On your own computer, gh auth login sets up git credentials for you."],
      handled: false
    },
    {
      slug: "git-dubious-ownership",
      area: "Git",
      title: "fatal: detected dubious ownership in repository at '/builds/group/project'",
      match: ["detected dubious ownership", "safe\\.directory"],
      where: "Git inside CI containers",
      cause: "Git refuses to work in a repository owned by another user, and in CI the checkout is often owned by a different UID than the one the container runs as.",
      fix: ["Mark the checkout as safe before running git commands:", "$ git config --global --add safe.directory \"$PWD\"", "Or run the job as the user that owns the files. Avoid safe.directory '*' on shared machines."],
      handled: false
    },
    {
      slug: "command-not-found-exit-127",
      area: "Any CI",
      title: "command not found (exit code 127)",
      match: [": command not found", "exit code 127", "exit status 127", "returned exit code 127"],
      where: "Any CI shell step",
      cause: "The program isn't installed in the image or runner the job uses, or it's installed somewhere outside PATH. Images like alpine, slim and distroless leave out most tools.",
      fix: ["Install it in the job, or switch to an image that has it, for example:", "$ apk add --no-cache curl bash   # alpine", "$ apt-get update && apt-get install -y --no-install-recommends curl   # debian/ubuntu", "Scripts with #!/bin/bash fail the same way on alpine, which has no bash: install it or use #!/bin/sh."],
      handled: false
    },
    {
      slug: "script-permission-denied-exit-126",
      area: "Any CI",
      title: "./gradlew: Permission denied (exit code 126)",
      match: [": permission denied.*\\b126\\b", "exit code 126", "^/bin/(ba)?sh: \\d*:? ?\\./[^:]+: permission denied", "\\./[\\w./-]+: permission denied"],
      where: "Any CI running a script from the repository",
      cause: "The script isn't marked executable in git. This often happens when it was committed from Windows, or created without chmod.",
      fix: ["Set the executable bit in git and commit it:", "$ git update-index --chmod=+x gradlew && git commit -m \"Make gradlew executable\"", "Or call it through the shell, which needs no executable bit: sh ./gradlew build."],
      handled: false
    },
    {
      slug: "cannot-perform-interactive-login-non-tty",
      area: "Any CI",
      title: "Error: Cannot perform an interactive login from a non TTY device",
      match: ["cannot perform an interactive login from a non tty device"],
      where: "docker login in any CI",
      cause: "docker login got no username or password, so it tried to ask for one. In CI that nearly always means a variable is empty: misspelled, not set, or protected and the job runs on an unprotected branch or tag.",
      fix: ["Check the variables reach the job without printing them:", "$ test -n \"$REGISTRY_USER\" && test -n \"$REGISTRY_PASSWORD\" && echo both set", "Log in non-interactively:", "$ echo \"$REGISTRY_PASSWORD\" | docker login \"$REGISTRY\" -u \"$REGISTRY_USER\" --password-stdin", "GitLab protected variables only exist on protected branches and tags; GitHub secrets don't reach pull requests from forks."],
      handled: false
    },
    {
      slug: "github-api-rate-limit-exceeded",
      area: "Any CI",
      title: "API rate limit exceeded for 203.0.113.7. (But here's the good news: Authenticated requests get a higher rate limit.)",
      match: ["api rate limit exceeded", "secondary rate limit", "x-ratelimit-remaining: 0"],
      where: "Any CI calling the GitHub API (gh, curl, actions that download releases)",
      cause: "Requests without a token share a limit of 60 per hour per IP address, and CI runners share IP addresses with many others. Tools that download binaries from GitHub releases (setup actions, installers) hit it often.",
      fix: ["Send a token with the requests. In GitHub Actions:", "$ env: { GH_TOKEN: ${{ github.token }} }", "Outside GitHub, a fine-grained token with no permissions still raises the limit to 5,000 requests per hour. Many setup tools read GITHUB_TOKEN automatically."],
      handled: false
    },
    {
      slug: "docker-sock-permission-denied",
      area: "Docker",
      title: "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock",
      match: ["permission denied while trying to connect to the docker daemon socket", "docker\\.sock.*permission denied", "dial unix /var/run/docker\\.sock: connect: permission denied"],
      where: "Self-hosted runners and Jenkins agents",
      cause: "The user the runner or agent runs as isn't allowed to use the Docker socket. Only root and members of the docker group are.",
      fix: ["Add the runner's user to the docker group, then restart the runner so it picks up the new group:", "$ sudo usermod -aG docker gitlab-runner   # or jenkins, or your Actions runner user", "Membership of the docker group is equivalent to root on that machine. On shared machines, prefer rootless Docker or a builder that needs no daemon, such as BuildKit rootless or kaniko."],
      handled: false
    },
    {
      slug: "docker-cache-export-not-supported-docker-driver",
      area: "Docker",
      title: "ERROR: failed to solve: cache export is not supported for the docker driver",
      match: ["cache export is not supported for the docker driver", "switch to a different driver"],
      where: "docker buildx with registry or GitHub Actions cache",
      cause: "--cache-to (registry, gha or local cache) needs a BuildKit builder that runs as a container. The default \"docker\" driver builds inside the daemon and can't export a cache.",
      fix: ["Create a container builder before building. Locally or in any CI:", "$ docker buildx create --use --driver docker-container", "In GitHub Actions, add docker/setup-buildx-action before docker/build-push-action, then use:", "$ cache-from: type=gha\ncache-to: type=gha,mode=max"],
      handled: false
    },
    {
      slug: "docker-multi-platform-not-supported-docker-driver",
      area: "Docker",
      title: "ERROR: Multi-platform build is not supported for the docker driver",
      match: ["multi-platform build is not supported for the docker driver", "multiple platforms feature is currently not supported for docker driver"],
      where: "docker buildx building for several platforms",
      cause: "--platform linux/amd64,linux/arm64 needs a container builder (and QEMU to emulate the other architecture); the default builder can only build for the machine it runs on.",
      fix: ["Set up emulation and a container builder, then build with --push (a multi-platform image can't be loaded into the local image store with the classic store):", "$ docker run --privileged --rm tonistiigi/binfmt --install all", "$ docker buildx create --use --driver docker-container", "$ docker buildx build --platform linux/amd64,linux/arm64 -t \"$IMAGE\" --push .", "In GitHub Actions use docker/setup-qemu-action and docker/setup-buildx-action."],
      handled: false
    },
    {
      slug: "no-space-left-on-device",
      area: "Docker",
      title: "no space left on device",
      match: ["no space left on device", "system\\.io\\.ioexception: no space left", "enospc"],
      where: "Any CI runner building images",
      cause: "The runner's disk is full. Docker images, build cache and dependency folders add up fast: GitHub-hosted runners have about 14 GB free, and self-hosted runners fill up over time because nothing cleans them.",
      fix: ["See what uses the space, then remove what isn't needed:", "$ df -h && docker system df", "$ docker system prune -af --filter \"until=24h\" && docker builder prune -af", "Make images smaller with multi-stage builds and a .dockerignore that leaves out node_modules, .git and build output. On self-hosted runners, schedule the prune; on GitHub-hosted ones, removing preinstalled toolchains you don't use (/usr/share/dotnet, /opt/ghc, /usr/local/lib/android) frees several GB."],
      handled: false
    },
    {
      slug: "docker-copy-file-not-found-in-build-context",
      area: "Docker",
      title: "failed to compute cache key: failed to calculate checksum of ref ...: \"/app.jar\": not found",
      match: ["failed to compute cache key", "failed to calculate checksum of ref", "copy failed: file not found in build context", "copy failed: stat .* no such file or directory"],
      where: "docker build",
      cause: "A COPY or ADD source isn't in the build context: the path is wrong or relative to the wrong folder, the file is excluded by .dockerignore, or it's produced by a step that didn't run before docker build (for example the jar from mvn package).",
      fix: ["Paths in COPY are relative to the context (the last argument of docker build), not to the Dockerfile. Check what the context contains and what .dockerignore excludes:", "$ docker build --no-cache --progress=plain -f Dockerfile .", "Build artifacts must exist before docker build runs, or be built inside a multi-stage Dockerfile so the image never depends on the runner's files."],
      handled: false
    },
    {
      slug: "docker-no-matching-manifest-platform",
      area: "Docker",
      title: "no matching manifest for linux/arm64/v8 in the manifest list entries",
      match: ["no matching manifest for", "does not provide the specified platform", "image with reference .* was found but does not match the specified platform"],
      where: "docker pull, docker build and Kubernetes nodes",
      cause: "The image was published only for other CPU architectures. Typical cases: an amd64-only image on an Apple Silicon Mac or an ARM node (AWS Graviton), or an image you built on a Mac (arm64) running on amd64 servers.",
      fix: ["Build or pull for the platform you run on:", "$ docker build --platform linux/amd64 -t \"$IMAGE\" .", "Better: publish a multi-platform image with docker buildx build --platform linux/amd64,linux/arm64, so it runs on both. Check what an image offers with docker buildx imagetools inspect IMAGE."],
      handled: false
    },
    {
      slug: "docker-failed-to-read-dockerfile",
      area: "Docker",
      title: "ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory",
      match: ["failed to read dockerfile", "open dockerfile: no such file or directory", "unable to prepare context: unable to evaluate symlinks in dockerfile path"],
      where: "docker build",
      cause: "docker build looks for a file named exactly Dockerfile in the build context folder. The job runs from another folder, the file is named differently (dockerfile, Dockerfile.prod), or it wasn't checked out.",
      fix: ["Point to the file and the context explicitly:", "$ docker build -f docker/Dockerfile.prod -t \"$IMAGE\" .", "The name is case-sensitive on Linux runners even if your Mac doesn't care."],
      handled: false
    },
    {
      slug: "docker-login-incorrect-username-or-password",
      area: "Docker",
      title: "Error response from daemon: Get \"https://registry-1.docker.io/v2/\": unauthorized: incorrect username or password",
      match: ["unauthorized: incorrect username or password", "login attempt to .* failed with status: 401", "unauthorized: authentication required"],
      where: "docker login in CI",
      cause: "The registry rejected the credentials: a typo in the username, a revoked or expired token, an email address used instead of the username (Docker Hub), or a token without the right scope.",
      fix: ["Use the account's username (not the email) and an access token as the password. Docker Hub tokens need Read & Write to push.", "$ echo \"$REGISTRY_PASSWORD\" | docker login docker.io -u \"$REGISTRY_USER\" --password-stdin", "For ghcr.io the token needs write:packages; for GitLab's registry use CI_REGISTRY_USER and CI_REGISTRY_PASSWORD inside GitLab CI."],
      handled: false
    },
    {
      slug: "docker-push-requested-access-denied",
      area: "Docker",
      title: "denied: requested access to the resource is denied",
      match: ["requested access to the resource is denied", "denied: requested access"],
      where: "docker push",
      cause: "The push isn't allowed for that image name: you're not logged in to that registry, the tag points to a namespace you can't write to (someone else's user or organization), or the token is read-only.",
      fix: ["The image name must start with the registry and a namespace you own. For Docker Hub that's your username or organization:", "$ docker tag app \"$DOCKERHUB_USER/app:$TAG\" && docker push \"$DOCKERHUB_USER/app:$TAG\"", "Log in to that exact registry host before pushing, with a token that has write access."],
      handled: false
    },
    {
      slug: "dockerfile-parse-error-unknown-instruction",
      area: "Docker",
      title: "dockerfile parse error on line 12: unknown instruction: APT-GET",
      match: ["dockerfile parse error", "unknown instruction:"],
      where: "docker build",
      cause: "A line doesn't start with a Dockerfile instruction. Usually a multi-line RUN lost a trailing backslash, so the next line is read as a new instruction, or there is a stray character or Windows line ending.",
      fix: ["Every continued line of a RUN must end with a backslash:", "$ RUN apt-get update \\\n    && apt-get install -y --no-install-recommends curl \\\n    && rm -rf /var/lib/apt/lists/*", "docker build --check (or hadolint) reports these before you push."],
      handled: false
    },
    {
      slug: "docker-pull-access-denied-repository-does-not-exist",
      area: "Docker",
      title: "pull access denied for myorg/base, repository does not exist or may require 'docker login'",
      match: ["pull access denied for .*repository does not exist", "may require 'docker login'", "repository does not exist or may require"],
      where: "docker build or docker run",
      cause: "The FROM image (or the image you run) is private, misspelled, or on another registry. Without a registry host, Docker assumes Docker Hub.",
      fix: ["Check the full name, including the registry host for anything not on Docker Hub (ghcr.io/org/image, registry.gitlab.com/group/image).", "Log in to that registry before the build so the pull is authorised:", "$ echo \"$TOKEN\" | docker login ghcr.io -u \"$USER\" --password-stdin"],
      handled: false
    },
    {
      slug: "docker-temporary-failure-resolving",
      area: "Docker",
      title: "Temporary failure resolving 'deb.debian.org' / Could not resolve host",
      match: ["temporary failure resolving", "could not resolve host", "name or service not known", "no such host"],
      where: "docker build steps that download packages",
      cause: "The build can't resolve DNS. On self-hosted runners it is usually a corporate DNS or proxy the build container doesn't inherit, or a Docker network whose DNS can't reach the outside. On hosted runners it is mostly a short outage of the package mirror.",
      fix: ["Pass the proxy settings through as build arguments (Docker forwards these names automatically):", "$ docker build --build-arg HTTP_PROXY --build-arg HTTPS_PROXY --build-arg NO_PROXY .", "Or build on the host network for that step: docker build --network host. For the daemon's DNS, set \"dns\" in /etc/docker/daemon.json and restart Docker."],
      handled: false
    },
    {
      slug: "docker-registry-client-timeout",
      area: "Docker",
      title: "net/http: request canceled while waiting for connection (Client.Timeout exceeded while awaiting headers)",
      match: ["client\\.timeout exceeded while awaiting headers", "request canceled while waiting for connection", "i/o timeout.*registry"],
      where: "docker pull and push",
      cause: "The registry didn't answer in time: no route to it from the runner (firewall, proxy, private network), or the registry is slow or down.",
      fix: ["Test from the runner itself:", "$ curl -sSI https://registry-1.docker.io/v2/", "Behind a proxy, configure the Docker daemon (not only your shell) with HTTP_PROXY and HTTPS_PROXY in a systemd drop-in, then restart Docker. A mirror or pull-through cache close to the runners helps with slowness and rate limits."],
      handled: false
    },
    {
      slug: "docker-entrypoint-permission-denied",
      area: "Docker",
      title: "exec /usr/local/bin/docker-entrypoint.sh: permission denied",
      match: ["exec .*: permission denied", "oci runtime create failed.*permission denied", "exec user process caused: permission denied"],
      where: "Containers starting a script",
      cause: "The container's entrypoint or command isn't executable for the user it runs as: the file lost its executable bit (committed from Windows, or COPY of a non-executable file), or a non-root user can't read it.",
      fix: ["Make it executable and readable while building the image:", "$ COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/", "Or fix it in git so every build gets it: git update-index --chmod=+x docker-entrypoint.sh."],
      handled: false
    },
    {
      slug: "docker-crlf-exec-user-process-no-such-file",
      area: "Docker",
      title: "exec /docker-entrypoint.sh: no such file or directory (the file exists)",
      match: ["exec /[^:]*\\.sh: no such file or directory", "\\.sh: no such file or directory", "exec user process caused: no such file or directory", "\\r: no such file or directory", "bash\\r", "/bin/sh\\^m"],
      where: "Containers starting a shell script written on Windows",
      cause: "The script has Windows line endings (CRLF), so its first line asks for \"/bin/sh\\r\", an interpreter that doesn't exist. It can also be a #!/bin/bash script in an image without bash (alpine).",
      fix: ["Convert the script to LF and keep git from converting it back:", "$ sed -i 's/\\r$//' docker-entrypoint.sh", "$ echo \"*.sh text eol=lf\" >> .gitattributes", "In alpine images, use #!/bin/sh or install bash."],
      handled: false
    },
    {
      slug: "docker-hub-pull-rate-limit",
      area: "Docker",
      title: "toomanyrequests: You have reached your pull rate limit. You may increase the limit by authenticating and upgrading",
      match: ["you have reached your (unauthenticated )?pull rate limit", "toomanyrequests: you have reached"],
      where: "Any CI pulling from Docker Hub",
      cause: "Docker Hub limits anonymous pulls per IP address, and CI runners share their IP addresses with many other users, so the limit runs out quickly.",
      fix: ["Log in to Docker Hub before pulling, even with a free account, so pulls count against your account instead of the shared IP:", "$ echo \"$DOCKERHUB_TOKEN\" | docker login -u \"$DOCKERHUB_USER\" --password-stdin", "Pull common base images from a mirror that has no such limit, such as public.ecr.aws/docker/library/node:24-alpine or mirror.gcr.io, or set up a pull-through cache."],
      handled: false
    },
    {
      slug: "x509-certificate-signed-by-unknown-authority",
      area: "TLS and certificates",
      title: "x509: certificate signed by unknown authority",
      match: ["certificate signed by unknown authority", "unable to get local issuer certificate", "self[- ]signed certificate in certificate chain", "certificate verify failed"],
      where: "Docker, Go, curl and git in CI",
      cause: "The program doesn't trust the CA that signed the server's certificate. Either the image has no CA certificates at all (scratch, distroless static, slim images without ca-certificates), or a corporate proxy or private registry uses its own CA.",
      fix: ["Add the system CA bundle to minimal images:", "$ RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates   # debian", "$ COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/   # scratch", "For a private CA, add its certificate to the trust store (copy it to /usr/local/share/ca-certificates/ and run update-ca-certificates). For a registry, Docker reads it from /etc/docker/certs.d/REGISTRY/ca.crt. Don't turn verification off."],
      handled: false
    },
    {
      slug: "x509-certificate-has-expired",
      area: "TLS and certificates",
      title: "x509: certificate has expired or is not yet valid",
      match: ["certificate has expired or is not yet valid", "certificate has expired", "certificate is not yet valid"],
      where: "kubectl, registries and HTTPS calls",
      cause: "Either the certificate really expired (a cluster's API certificates after a year without renewal, a registry or Ingress certificate nobody renewed), or the clock on the machine checking it is wrong.",
      fix: ["Check the dates the server presents:", "$ echo | openssl s_client -connect host:443 -servername host 2>/dev/null | openssl x509 -noout -dates", "Renew the certificate (kubeadm certs renew all on kubeadm clusters, then restart the control plane; cert-manager renews Ingress certificates by itself when it works). If the dates are fine, sync the machine's clock."],
      handled: false
    },
    {
      slug: "x509-certificate-valid-for-other-name",
      area: "TLS and certificates",
      title: "x509: certificate is valid for ingress.local, not app.example.com",
      match: ["certificate is valid for .*, not ", "no alternative certificate subject name matches", "hostname mismatch"],
      where: "HTTPS, kubectl and registries",
      cause: "The server presented a certificate for other names. On Kubernetes this is often the Ingress controller's default self-signed certificate, which means no certificate was issued for your host yet or the Ingress has no tls: section for it.",
      fix: ["Check the Ingress lists the host under tls: and that a Certificate for it is Ready:", "$ kubectl get certificate -A && kubectl describe ingress -n NAMESPACE", "For kubectl, the cluster address in your kubeconfig must be one of the names (or IPs) in the API server certificate."],
      handled: false
    },
    {
      slug: "http-response-to-https-client",
      area: "TLS and certificates",
      title: "http: server gave HTTP response to HTTPS client",
      match: ["server gave http response to https client"],
      where: "Docker with a private registry",
      cause: "Docker always talks HTTPS to registries, but this registry only speaks plain HTTP (common for a test registry on port 5000).",
      fix: ["Put TLS in front of the registry (recommended). For a lab registry only, allow it in /etc/docker/daemon.json on every machine that pulls or pushes, then restart Docker:", "$ { \"insecure-registries\": [\"registry.internal:5000\"] }", "Kubernetes nodes need the same in their container runtime's configuration (containerd hosts.toml)."],
      handled: false
    },
    {
      slug: "cert-manager-http01-challenge-404",
      area: "TLS and certificates",
      title: "Waiting for HTTP-01 challenge propagation: wrong status code '404', expected '200'",
      match: ["waiting for http-01 challenge propagation", "wrong status code '40[34]'", "issuing certificate as secret does not exist"],
      where: "cert-manager with Let's Encrypt on Kubernetes",
      cause: "Let's Encrypt has to fetch a token from http://your-host/.well-known/acme-challenge/ and that request doesn't reach cert-manager's solver: DNS doesn't point at the Ingress controller yet, port 80 is blocked, or the solver's ingress class doesn't match your controller.",
      fix: ["Check DNS points at the controller's address and port 80 is open:", "$ dig +short app.example.com && kubectl -n traefik get service traefik", "The ClusterIssuer's http01 solver must use your controller's class (ingressClassName: traefik or nginx). Follow the chain with kubectl describe certificate, then order, then challenge."],
      handled: false
    },
    {
      slug: "letsencrypt-too-many-certificates",
      area: "TLS and certificates",
      title: "too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s",
      match: ["too many certificates .* already issued", "too many failed authorizations", "urn:ietf:params:acme:error:ratelimited"],
      where: "cert-manager or certbot with Let's Encrypt",
      cause: "Let's Encrypt rate limits repeated requests: at most 5 certificates for the same set of names per week, and a limited number of failed validations per hour. Re-creating test clusters or a broken challenge setup in a loop hits them.",
      fix: ["Wait for the window in the message to pass; the limit can't be lifted for you.", "Test against the staging environment until issuing works, then switch:", "$ server: https://acme-staging-v02.api.letsencrypt.org/directory", "Keep the certificate Secret when you reinstall an app, so cert-manager reuses it instead of requesting a new one."],
      handled: false
    },
    {
      slug: "crashloopbackoff",
      area: "Kubernetes",
      title: "CrashLoopBackOff: Back-off restarting failed container",
      match: ["crashloopbackoff", "back-off restarting failed container"],
      where: "Kubernetes",
      cause: "The container starts and then exits, again and again, and Kubernetes waits longer between each restart. The reason is in the container's own output: a missing environment variable or config, a database it can't reach, a wrong start command, or a crash on startup.",
      fix: ["Read the output of the run that crashed (not the current one) and the exit code:", "$ kubectl -n <namespace> logs <pod> --previous", "$ kubectl -n <namespace> describe pod <pod>", "Exit code 137 means it was killed for using too much memory (see OOMKilled); 1 or 2 usually means the app itself failed; 127 means the start command wasn't found in the image."],
      handled: false
    },
    {
      slug: "createcontainerconfigerror-secret-not-found",
      area: "Kubernetes",
      title: "CreateContainerConfigError: secret \"app-secrets\" not found",
      match: ["createcontainerconfigerror", "secret \".*\" not found", "configmap \".*\" not found", "couldn't find key .* in secret"],
      where: "Kubernetes",
      cause: "The pod refers to a Secret or ConfigMap (or a key in one) that doesn't exist in the pod's namespace. Secrets aren't shared between namespaces, and a pipeline that deploys to a new namespace doesn't copy them.",
      fix: ["See what exists in that namespace:", "$ kubectl -n <namespace> get secrets,configmaps", "Create it there (from your secret store or by hand), or mark the reference optional if the app can start without it:", "$ secretKeyRef: { name: app-secrets, key: API_KEY, optional: true }"],
      handled: false
    },
    {
      slug: "failedscheduling-insufficient-cpu-memory",
      area: "Kubernetes",
      title: "0/3 nodes are available: 3 Insufficient cpu.",
      match: ["\\d+/\\d+ nodes are available", "insufficient (cpu|memory)", "failedscheduling", "didn't match pod's node affinity", "had untolerated taint"],
      where: "Kubernetes scheduling",
      cause: "No node has enough unreserved CPU or memory for the pod's requests, or the pod's node selector, affinity or taints rule out the nodes that do. The pod stays Pending until that changes.",
      fix: ["See what is requested and what is free:", "$ kubectl describe nodes | grep -A5 \"Allocated resources\"", "Lower the requests to what the app really uses, remove old workloads, or add nodes (or let the cluster autoscaler add them). \"untolerated taint\" or \"node affinity\" in the message means scheduling rules, not size, are the problem."],
      handled: false
    },
    {
      slug: "pod-has-unbound-persistentvolumeclaims",
      area: "Kubernetes",
      title: "pod has unbound immediate PersistentVolumeClaims",
      match: ["unbound immediate persistentvolumeclaims", "waiting for a volume to be created", "no persistent volumes available for this claim", "storageclass\\.storage\\.k8s\\.io \".*\" not found"],
      where: "Kubernetes storage",
      cause: "The pod needs a PersistentVolumeClaim that has no volume yet: the cluster has no default StorageClass, the claim names one that doesn't exist, or the storage provisioner can't create a disk (quota, zone).",
      fix: ["Check the claim's events and which StorageClasses exist:", "$ kubectl -n <namespace> describe pvc && kubectl get storageclass", "Set storageClassName to one that exists, or mark one as default. Local clusters (kind, k3d, minikube) come with one; bare-metal clusters need a provisioner such as local-path-provisioner or Longhorn."],
      handled: false
    },
    {
      slug: "no-matches-for-kind-in-version",
      area: "Kubernetes",
      title: "no matches for kind \"Ingress\" in version \"extensions/v1beta1\"",
      match: ["no matches for kind", "ensure crds are installed first", "the server could not find the requested resource"],
      where: "kubectl apply and Helm on newer clusters",
      cause: "The manifest uses an API version the cluster no longer serves (removed in a Kubernetes upgrade), or a custom resource whose CRD isn't installed (for example a cert-manager Certificate before cert-manager).",
      fix: ["See which versions the cluster serves for that kind:", "$ kubectl api-resources | grep -i ingress", "Update the apiVersion (Ingress is networking.k8s.io/v1, HPA is autoscaling/v2, CronJob is batch/v1) and adjust fields that changed with it. For custom resources, install the operator or its CRDs first."],
      handled: false
    },
    {
      slug: "kubernetes-rbac-cannot-resource-forbidden",
      area: "Kubernetes",
      title: "Error from server (Forbidden): deployments.apps is forbidden: User \"system:serviceaccount:ci:deployer\" cannot create resource \"deployments\"",
      match: ["cannot (get|list|watch|create|update|patch|delete) resource", "error from server \\(forbidden\\)"],
      where: "kubectl and Helm with a limited account",
      cause: "The identity CI uses isn't allowed that action on that resource in that namespace. The message names who, what and where.",
      fix: ["Ask the cluster exactly what is allowed:", "$ kubectl auth can-i create deployments -n <namespace> --as system:serviceaccount:ci:deployer", "Bind a role that covers it in the namespaces CI deploys to (for example the built-in admin ClusterRole through a RoleBinding). Avoid cluster-admin for CI."],
      handled: false
    },
    {
      slug: "kubernetes-namespace-not-found",
      area: "Kubernetes",
      title: "Error from server (NotFound): namespaces \"staging\" not found",
      match: ["namespaces \".*\" not found", "namespace \".*\" not found"],
      where: "kubectl and Helm",
      cause: "The namespace doesn't exist yet on this cluster, or the command is talking to a different cluster than you think.",
      fix: ["Create it (Helm can do it as part of the install):", "$ kubectl create namespace staging", "$ helm upgrade --install app ./chart -n staging --create-namespace", "Check the context first: kubectl config current-context."],
      handled: false
    },
    {
      slug: "kubectl-must-be-logged-in-unauthorized",
      area: "Kubernetes",
      title: "error: You must be logged in to the server (Unauthorized)",
      match: ["you must be logged in to the server", "\\(unauthorized\\)", "provide credentials"],
      where: "kubectl and Helm in CI",
      cause: "The cluster rejected the credentials in the kubeconfig: an expired token or client certificate, a cloud login (EKS, GKE, AKS) that only works on your computer, or a service account token that was deleted.",
      fix: ["Test the kubeconfig CI uses, not your own:", "$ KUBECONFIG=./ci-kubeconfig kubectl auth whoami", "Give CI its own long-lived identity: a service account token, or the cloud's CI login (EKS access entries, GKE Workload Identity Federation, AKS with a service principal). Short-lived tokens copied from your machine expire within hours."],
      handled: false
    },
    {
      slug: "readiness-probe-http-statuscode",
      area: "Kubernetes",
      title: "Readiness probe failed: HTTP probe failed with statuscode: 404",
      match: ["http probe failed with statuscode", "probe failed with statuscode: \\d+"],
      where: "Kubernetes",
      cause: "The app is running and answering, but not with a 2xx or 3xx on the probe path: the path doesn't exist (404), the app reports itself unhealthy (503), or it redirects to HTTPS or a login page.",
      fix: ["Call the path from inside the pod to see what it answers:", "$ kubectl -n <namespace> exec deploy/<app> -- wget -qSO- http://127.0.0.1:<port>/healthz", "Point the probe at a cheap endpoint that returns 200 without login or redirects, and give slow starters a startupProbe instead of a long initialDelaySeconds."],
      handled: false
    },
    {
      slug: "pod-evicted-ephemeral-storage",
      area: "Kubernetes",
      title: "Evicted: The node was low on resource: ephemeral-storage.",
      match: ["the node was low on resource", "evicted", "ephemeral-storage"],
      where: "Kubernetes nodes",
      cause: "The node ran short of disk (or memory) and the kubelet removed pods to recover, starting with those using more than they requested. Apps writing logs or temp files inside the container are the usual cause.",
      fix: ["Find out what fills the disk and set limits so one pod can't take the node down:", "$ resources: { requests: { ephemeral-storage: 1Gi }, limits: { ephemeral-storage: 2Gi } }", "Log to stdout instead of files, use an emptyDir with sizeLimit for scratch space, and clean up evicted pods: kubectl delete pod --field-selector=status.phase=Failed -n <namespace>."],
      handled: false
    },
    {
      slug: "deployment-exceeded-progress-deadline",
      area: "Kubernetes",
      title: "error: deployment \"app\" exceeded its progress deadline",
      match: ["exceeded its progress deadline", "progressdeadlineexceeded"],
      where: "kubectl rollout status in CI",
      cause: "The new version's pods didn't become ready within the deadline (10 minutes by default): they crash, fail their readiness probe, can't pull the image or can't be scheduled. The old pods keep serving.",
      fix: ["Look at the new pods, which hold the real reason:", "$ kubectl -n <namespace> get pods -l app=<app> && kubectl -n <namespace> describe pod <newest-pod>", "Roll back if production is affected: kubectl -n <namespace> rollout undo deployment/app (or helm rollback app)."],
      handled: false
    },
    {
      slug: "field-is-immutable-selector",
      area: "Kubernetes",
      title: "The Deployment \"app\" is invalid: spec.selector: Invalid value: ...: field is immutable",
      match: ["field is immutable", "spec\\.selector.*invalid value"],
      where: "kubectl apply and helm upgrade",
      cause: "Some fields can't be changed after an object is created, most often a Deployment's spec.selector (its labels), a Service's clusterIP or a Job's template. Renaming a chart or changing its labels changes the selector.",
      fix: ["Keep selector labels stable between releases. If the change is intended, delete and recreate the object (this restarts its pods):", "$ kubectl -n <namespace> delete deployment app && helm upgrade --install app ./chart -n <namespace>", "For Jobs, give each release a new name, for example with the release revision in it."],
      handled: false
    },
    {
      slug: "helm-invalid-ownership-metadata",
      area: "Helm",
      title: "Error: INSTALLATION FAILED: Unable to continue with install: Service \"app\" in namespace \"prod\" exists and cannot be imported into the current release: invalid ownership metadata",
      match: ["invalid ownership metadata", "cannot be imported into the current release", "exists and cannot be imported"],
      where: "Helm",
      cause: "An object the chart wants to create already exists, created by kubectl apply, another release or a different release name. Helm only manages objects carrying its labels and annotations.",
      fix: ["If the object should belong to this release, adopt it by adding Helm's metadata, then run the install again:", "$ kubectl -n prod label service app app.kubernetes.io/managed-by=Helm", "$ kubectl -n prod annotate service app meta.helm.sh/release-name=app meta.helm.sh/release-namespace=prod", "If it belongs to something else, rename the object in the chart instead."],
      handled: false
    },
    {
      slug: "helm-cannot-reuse-name-still-in-use",
      area: "Helm",
      title: "Error: INSTALLATION FAILED: cannot re-use a name that is still in use",
      match: ["cannot re-use a name that is still in use"],
      where: "Helm",
      cause: "helm install was run for a release name that already exists in that namespace, often a failed earlier attempt.",
      fix: ["Use the same command for first and later deploys, which installs or upgrades as needed:", "$ helm upgrade --install app ./chart -n <namespace>", "If an old failed release is in the way: helm -n <namespace> list --all, then helm -n <namespace> uninstall app."],
      handled: false
    },
    {
      slug: "helm-timed-out-waiting-for-condition",
      area: "Helm",
      title: "Error: UPGRADE FAILED: timed out waiting for the condition",
      match: ["timed out waiting for the condition", "context deadline exceeded", "resource not ready"],
      where: "helm upgrade --wait",
      cause: "With --wait (or --atomic), Helm waits until the pods are ready, and they weren't within --timeout (5 minutes by default). The reason is in the pods: crashes, failing probes, image pull errors or no room to schedule.",
      fix: ["Look at the pods while it waits or right after:", "$ kubectl -n <namespace> get pods && kubectl -n <namespace> describe pod <pod>", "Fix that cause rather than raising the timeout. --atomic rolls back to the last working release automatically when this happens."],
      handled: false
    },
    {
      slug: "helm-chart-requires-kubeversion",
      area: "Helm",
      title: "Error: chart requires kubeVersion: >=1.29.0-0 which is incompatible with Kubernetes v1.27.3",
      match: ["chart requires kubeversion", "incompatible with kubernetes v"],
      where: "Helm",
      cause: "The chart declares the Kubernetes versions it supports and your cluster is older (or newer) than that.",
      fix: ["Pin an older chart version that supports your cluster:", "$ helm search repo <chart> --versions", "$ helm upgrade --install app <repo>/<chart> --version <older-version>", "Or upgrade the cluster. Managed clusters drop support for old versions within about a year anyway."],
      handled: false
    },
    {
      slug: "helm-yaml-parse-error",
      area: "Helm",
      title: "Error: YAML parse error on chart/templates/deployment.yaml: error converting YAML to JSON: yaml: line 23: did not find expected key",
      match: ["yaml parse error on", "error converting yaml to json", "did not find expected key", "mapping values are not allowed in this context"],
      where: "Helm templates",
      cause: "A template renders to invalid YAML, nearly always an indentation problem: a toYaml block without nindent, or a value containing a colon or # that needs quotes.",
      fix: ["Render the chart locally to see the output around that line:", "$ helm template app ./chart --debug > /tmp/out.yaml", "Indent included blocks with nindent and quote string values:", "$ {{- toYaml .Values.resources | nindent 12 }}   and   value: {{ .Values.message | quote }}"],
      handled: false
    },
    {
      slug: "helm-template-nil-pointer",
      area: "Helm",
      title: "Error: template: chart/templates/ingress.yaml:8:20: executing \"chart/templates/ingress.yaml\" at <.Values.ingress.host>: nil pointer evaluating interface {}.host",
      match: ["nil pointer evaluating interface", "executing \".*\" at <\\.values"],
      where: "Helm templates",
      cause: "The template reads a nested value whose parent isn't set in values.yaml (or was set to null by an override), so Helm can't go one level deeper.",
      fix: ["Give the parent a default in values.yaml, or guard the template:", "$ {{- with .Values.ingress }}{{ .host }}{{ end }}", "Check what Helm actually received: helm get values app -n <namespace> --all."],
      handled: false
    },
    {
      slug: "helm-dependency-missing-in-charts-directory",
      area: "Helm",
      title: "Error: found in Chart.yaml, but missing in charts/ directory: postgresql",
      match: ["missing in charts/ directory", "found in chart\\.yaml, but missing"],
      where: "Helm charts with dependencies",
      cause: "Chart.yaml lists dependencies, but they were never downloaded into charts/. charts/ is usually git-ignored, so a fresh CI checkout never has them.",
      fix: ["Download them before installing or packaging:", "$ helm dependency build ./chart", "Commit Chart.lock so CI gets the same versions every time. If the dependency's repository isn't added on the runner, add it first with helm repo add."],
      handled: false
    },
    {
      slug: "helm-repo-not-found",
      area: "Helm",
      title: "Error: repo myrepo not found / no cached repo found. (try 'helm repo update')",
      match: ["error: repo .* not found", "no cached repo found", "try 'helm repo update'"],
      where: "Helm in CI",
      cause: "The chart refers to a repository by name, and names only exist on the machine where helm repo add was run. A CI runner starts with none.",
      fix: ["Add and update the repository in the job before installing:", "$ helm repo add myrepo https://charts.example.com && helm repo update", "Or skip repository names entirely: install from an OCI registry (helm upgrade --install app oci://registry.example.com/charts/app) or pass --repo URL with the chart name."],
      handled: false
    },
    {
      slug: "helm-release-secret-too-long",
      area: "Helm",
      title: "Error: create: failed to create: Secret \"sh.helm.release.v1.app.v1\" is invalid: data: Too long: must have at most 1048576 bytes",
      match: ["sh\\.helm\\.release\\.v1\\..*too long", "must have at most 1048576 bytes"],
      where: "Helm with large charts",
      cause: "Helm stores each release, including the rendered chart and its files, in a Secret, and Kubernetes limits Secrets to 1 MB. Large files inside the chart folder (dashboards, test data, a stray build folder) push it over.",
      fix: ["Leave unneeded files out of the chart with a .helmignore in the chart folder:", "$ printf \"*.tgz\\n.git/\\ntests/\\nnode_modules/\\n\" >> chart/.helmignore", "Move big configuration files into ConfigMaps created outside the chart, or load them from the app's image."],
      handled: false
    },
    {
      slug: "npm-eresolve-unable-to-resolve-dependency-tree",
      area: "Node.js",
      title: "npm ERR! code ERESOLVE: unable to resolve dependency tree",
      match: ["code eresolve", "unable to resolve dependency tree", "could not resolve dependency", "conflicting peer dependency"],
      where: "npm install and npm ci",
      cause: "Two packages need incompatible versions of a peer dependency (for example a plugin that only supports an older React or ESLint). npm 7 and later refuse to install such a tree instead of warning.",
      fix: ["Upgrade the package that lags behind to a version supporting the peer you use; the error lists both sides.", "If you've checked that it works anyway, record the decision for everyone (and CI) in .npmrc instead of passing a flag each time:", "$ echo \"legacy-peer-deps=true\" >> .npmrc", "Then regenerate package-lock.json and commit both files."],
      handled: false
    },
    {
      slug: "npm-e401-unable-to-authenticate",
      area: "Node.js",
      title: "npm ERR! code E401 Unable to authenticate, need: Basic realm=\"...\"",
      match: ["npm err! code e401", "unable to authenticate, need", "npm error code e401", "401 unauthorized - get https://npm"],
      where: "npm with a private registry or GitHub Packages",
      cause: "npm sent no token, or a wrong one, to a registry that requires login: a private registry, GitHub Packages or an Artifactory/Nexus proxy. In CI the token variable is often missing or the .npmrc refers to another name.",
      fix: ["Put a project .npmrc in the repository that reads the token from the environment (never the token itself):", "$ @myorg:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}", "Then set NODE_AUTH_TOKEN in the job from a secret. Inside a Docker build, pass it as a build secret (RUN --mount=type=secret) so it doesn't stay in an image layer."],
      handled: false
    },
    {
      slug: "javascript-heap-out-of-memory",
      area: "Node.js",
      title: "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
      match: ["javascript heap out of memory", "reached heap limit", "ineffective mark-compacts near heap limit"],
      where: "Node.js builds and tests in CI",
      cause: "Node.js stopped because its heap limit was reached. Big builds (webpack, TypeScript, Next.js) on runners with little memory, or tests that leak memory, are the usual cause.",
      fix: ["Raise the limit for that step, staying below the runner's memory:", "$ NODE_OPTIONS=--max-old-space-size=4096 npm run build", "If it keeps growing, run fewer test workers (jest --maxWorkers=2) or turn off source maps in CI builds."],
      handled: false
    },
    {
      slug: "node-cannot-find-module",
      area: "Node.js",
      title: "Error: Cannot find module 'express'",
      match: ["cannot find module '", "err_module_not_found", "module_not_found"],
      where: "Node.js in containers and CI",
      cause: "The package isn't installed where Node looks for it: it's listed under devDependencies but the image installs production dependencies only, node_modules wasn't copied into the final image stage, or the path in a relative import is wrong (and case-sensitive on Linux).",
      fix: ["Move packages the app needs at runtime to dependencies, then reinstall and commit the lockfile:", "$ npm install --save express", "In a multi-stage Dockerfile, copy node_modules (or run npm ci --omit=dev) in the final stage. A relative path that works on macOS can fail on Linux if the letter case differs."],
      handled: false
    },
    {
      slug: "npm-enoent-package-json",
      area: "Node.js",
      title: "npm ERR! enoent Could not read package.json: Error: ENOENT: no such file or directory",
      match: ["could not read package\\.json", "enoent.*package\\.json", "no such file or directory, open .*package\\.json"],
      where: "npm in CI and Docker",
      cause: "npm runs in a folder without package.json: the job's working directory is the repository root but the app is in a subfolder, or the Dockerfile runs npm before copying package.json.",
      fix: ["Run npm in the app's folder. GitHub Actions: working-directory: app. GitLab CI: cd app in the script.", "In a Dockerfile, copy the manifests first, then install:", "$ COPY package.json package-lock.json ./\nRUN npm ci"],
      handled: false
    },
    {
      slug: "node-eacces-permission-denied-non-root",
      area: "Node.js",
      title: "Error: EACCES: permission denied, mkdir '/app/node_modules/.cache'",
      match: ["eacces: permission denied", "eacces"],
      where: "Node.js containers running as a non-root user",
      cause: "The container runs as a non-root user (good), but the files it writes to were created by root during the build, so the user can't write there.",
      fix: ["Give the runtime user the folders it writes to when you copy them:", "$ COPY --chown=node:node . .", "Or point caches to a writable place such as /tmp. Don't switch back to root to make it go away."],
      handled: false
    },
    {
      slug: "node-eaddrinuse",
      area: "Node.js",
      title: "Error: listen EADDRINUSE: address already in use :::3000",
      match: ["eaddrinuse", "address already in use"],
      where: "Local docker compose and tests",
      cause: "Another process already listens on that port: a previous run that didn't stop, another container from docker compose, or tests that start servers in parallel on a fixed port.",
      fix: ["Find and stop what holds the port:", "$ lsof -i :3000   # or: docker ps --format \"{{.Names}} {{.Ports}}\"", "In tests, listen on port 0 to get a free port, and close servers in afterAll."],
      handled: false
    },
    {
      slug: "yarn-engine-incompatible",
      area: "Node.js",
      title: "error my-app@1.0.0: The engine \"node\" is incompatible with this module. Expected version \">=20\". Got \"18.19.0\"",
      match: ["the engine \"node\" is incompatible", "(error|err!).*unsupported engine", "(error|err!).*ebadengine"],  // npm's "warn EBADENGINE" is only a warning
      where: "Yarn and npm in CI",
      cause: "package.json (yours or a dependency's) requires a newer Node.js than the runner or image uses.",
      fix: ["Use the required version in CI and in the Dockerfile, for example:", "$ - uses: actions/setup-node@v4\n  with: { node-version: 24 }", "$ FROM node:24-alpine", "Keep one source of truth with an .nvmrc or the engines field, and read it in CI (setup-node has node-version-file)."],
      handled: false
    },
    {
      slug: "python-modulenotfounderror",
      area: "Python",
      title: "ModuleNotFoundError: No module named 'requests'",
      match: ["modulenotfounderror: no module named", "no module named"],
      where: "Python in CI and containers",
      cause: "The package isn't installed in the Python that runs the code: it's missing from requirements.txt, it was installed into another interpreter or virtual environment, or the code is started from a folder where your own package isn't importable.",
      fix: ["Add it to requirements.txt and install with the same interpreter that runs the code:", "$ python -m pip install -r requirements.txt && python -m pytest", "For your own package, run from the project root or install it in editable mode (pip install -e .). In multi-stage Dockerfiles, copy the virtual environment or site-packages into the final stage."],
      handled: false
    },
    {
      slug: "pip-externally-managed-environment",
      area: "Python",
      title: "error: externally-managed-environment",
      match: ["externally-managed-environment", "this environment is externally managed"],
      where: "pip on recent Debian, Ubuntu and Python images",
      cause: "Recent Linux distributions mark the system Python as managed by the OS (PEP 668), and pip refuses to install packages into it so it can't break system tools.",
      fix: ["Use a virtual environment (works the same in CI and Dockerfiles):", "$ python3 -m venv /opt/venv && . /opt/venv/bin/activate && pip install -r requirements.txt", "In a Dockerfile, set ENV PATH=\"/opt/venv/bin:$PATH\" after creating it. The official python images don't have this restriction, only distribution images like debian and ubuntu."],
      handled: false
    },
    {
      slug: "pip-no-matching-distribution-found",
      area: "Python",
      title: "ERROR: Could not find a version that satisfies the requirement x==1.2.3 (from versions: ...) ERROR: No matching distribution found",
      match: ["could not find a version that satisfies the requirement", "no matching distribution found"],
      where: "pip install",
      cause: "pip found no release that fits: the version doesn't exist, it doesn't support the Python version in the image (too old or too new), there's no wheel for the platform, or the package is on a private index pip wasn't told about.",
      fix: ["The \"from versions\" list in the message shows what pip can see. Match the Python version to what your requirements support:", "$ python --version && pip index versions <package>", "For a private index, pass it with --extra-index-url (from a secret) or PIP_EXTRA_INDEX_URL."],
      handled: false
    },
    {
      slug: "gunicorn-failed-to-find-attribute-app",
      area: "Python",
      title: "Failed to find attribute 'app' in 'app'.",
      match: ["failed to find attribute '", "failed to find application object", "worker failed to boot"],
      where: "Gunicorn in containers",
      cause: "Gunicorn is pointed at module:variable and the variable isn't there: the Flask or FastAPI object has another name, the app is created by a factory function, or the module is in a subfolder.",
      fix: ["Point it at the right module and object, for example app/main.py with app = FastAPI():", "$ gunicorn -k uvicorn.workers.UvicornWorker -b 0.0.0.0:$PORT app.main:app", "For a factory function: gunicorn \"app:create_app()\". Run the import by hand to see the real error: python -c \"import app.main\"."],
      handled: false
    },
    {
      slug: "pip-pg-config-executable-not-found",
      area: "Python",
      title: "Error: pg_config executable not found. (Failed building wheel for psycopg2)",
      match: ["pg_config executable not found", "failed building wheel for", "error: command .*gcc.* failed", "python\\.h: no such file or directory"],
      where: "pip install in slim or alpine images",
      cause: "pip is compiling a package from source because no ready-made wheel fits the image, and the image lacks the compiler and headers. Alpine (musl) and new Python versions are the usual reasons there's no wheel.",
      fix: ["Prefer a package that ships wheels, for example psycopg2-binary or psycopg[binary] instead of psycopg2.", "Or install the build tools in a build stage only:", "$ RUN apt-get update && apt-get install -y --no-install-recommends gcc libpq-dev", "Debian-based slim images get wheels for far more packages than alpine."],
      handled: false
    },
    {
      slug: "cannot-open-shared-object-file",
      area: "Python",
      title: "ImportError: libGL.so.1: cannot open shared object file: No such file or directory",
      match: ["cannot open shared object file", "error while loading shared libraries"],
      where: "Containers built from slim or alpine images",
      cause: "A compiled library needs a system library that the slim image doesn't include. OpenCV, Pillow, psycopg2 and database drivers are typical, and so are Go or Rust binaries built against glibc running on alpine.",
      fix: ["Install the missing library in the image, for example for OpenCV on Debian:", "$ RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0", "Or use the headless variant of the package (opencv-python-headless). For binaries, build on the same base image you run on, or build them static."],
      handled: false
    },
    {
      slug: "pytest-importerror-while-importing-test-module",
      area: "Python",
      title: "ImportError while importing test module /builds/app/tests/test_api.py",
      match: ["importerror while importing test module", "error collecting"],
      where: "pytest in CI",
      cause: "pytest can't import your code from the tests: the project isn't on the import path in CI (it worked locally because of the folder you ran from or an editable install), or a dependency is missing.",
      fix: ["The lines after the message show the real ImportError. To make your package importable, install it or tell pytest where it is:", "$ pip install -e .", "$ [tool.pytest.ini_options]\npythonpath = [\"src\"]", "Run pytest as python -m pytest, which also adds the current folder to the path."],
      handled: false
    },
    {
      slug: "go-missing-go-sum-entry",
      area: "Go",
      title: "missing go.sum entry for module providing package github.com/x/y; to add: go mod download github.com/x/y",
      match: ["missing go\\.sum entry", "updates to go\\.mod needed", "go: inconsistent vendoring"],
      where: "go build and go test in CI",
      cause: "go.mod and go.sum don't match the imports: a dependency was added or upgraded locally without running go mod tidy, or go.sum wasn't committed.",
      fix: ["Tidy and commit both files:", "$ go mod tidy && git add go.mod go.sum && git commit -m \"Tidy modules\"", "Add a check to CI so it fails early with a clear message: go mod tidy && git diff --exit-code go.mod go.sum."],
      handled: false
    },
    {
      slug: "go-private-module-terminal-prompts-disabled",
      area: "Go",
      title: "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      match: ["could not read username for .*terminal prompts disabled", "terminal prompts disabled", "reading .*go\\.mod at revision .*: git ls-remote"],
      where: "Go builds that use private modules",
      cause: "go is downloading a private module directly from git (because GOPRIVATE tells it to skip the public proxy, or because the proxy can't see it) and git has no credentials, so it would need to ask for a password.",
      fix: ["Tell Go which modules are private and give git a token for them:", "$ go env -w GOPRIVATE=github.com/myorg/*", "$ git config --global url.\"https://x-access-token:${GH_TOKEN}@github.com/\".insteadOf \"https://github.com/\"", "In a Dockerfile, pass the token as a build secret (RUN --mount=type=secret) rather than a build argument, so it isn't stored in the image."],
      handled: false
    },
    {
      slug: "go-mod-requires-newer-go",
      area: "Go",
      title: "go: go.mod requires go >= 1.26 (running go 1.24.4; GOTOOLCHAIN=local)",
      match: ["go\\.mod requires go >=", "go: download go\\d.*toolchain", "requires go >= .* \\(running go"],
      where: "Go in CI and Docker",
      cause: "go.mod asks for a newer Go than the image or runner has, and GOTOOLCHAIN=local (set in the official images) stops Go from downloading the right version itself.",
      fix: ["Use a Go version at least as new as the go line in go.mod:", "$ FROM golang:1.26 AS build", "$ - uses: actions/setup-go@v5\n  with: { go-version-file: go.mod }", "Reading the version from go.mod keeps CI and the module in step."],
      handled: false
    },
    {
      slug: "go-cannot-find-main-module",
      area: "Go",
      title: "go: cannot find main module, but found .git/config in /src (go.mod file not found in current directory or any parent directory)",
      match: ["cannot find main module", "go\\.mod file not found in current directory or any parent directory"],
      where: "Go commands in CI and Docker",
      cause: "The go command ran outside the module: the job or Dockerfile works in a different folder than the one with go.mod, or go.mod wasn't copied into the image before go build.",
      fix: ["Run go from the module folder, and in a Dockerfile copy go.mod and go.sum first:", "$ WORKDIR /src\nCOPY go.mod go.sum ./\nRUN go mod download\nCOPY . .", "In a repository with several modules, set the working directory per job, or use a go.work file."],
      handled: false
    },
    {
      slug: "maven-could-not-resolve-dependencies",
      area: "Java",
      title: "[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.example:app:jar:1.0",
      match: ["could not resolve dependencies for project", "could not transfer artifact", "was not found in https?://.* during a previous attempt", "failed to read artifact descriptor"],
      where: "Maven builds in CI",
      cause: "Maven couldn't download a dependency: it doesn't exist in the repositories configured, a private repository needs credentials that CI lacks, or an earlier failure was cached in ~/.m2 (\"during a previous attempt\").",
      fix: ["Run once with -U to retry downloads that failed before, and read which repository was asked:", "$ mvn -B -U -e package", "For a private repository, give CI a settings.xml whose server id matches the repository id in pom.xml, with credentials from secrets (mvn -s ci-settings.xml)."],
      handled: false
    },
    {
      slug: "java-unsupported-class-file-version",
      area: "Java",
      title: "java.lang.UnsupportedClassVersionError: ... has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes class file versions up to 61.0",
      match: ["unsupportedclassversionerror", "compiled by a more recent version of the java runtime", "unsupported class file major version"],
      where: "Java in CI and containers",
      cause: "Code compiled for a newer Java runs on an older one, for example built with JDK 21 (class version 65) and run on a Java 17 image (61). It also happens when build tools themselves run on a Java older than the project needs.",
      fix: ["Run with the same Java you build with. Versions: 61 = 17, 65 = 21, 69 = 25. In the Dockerfile:", "$ FROM eclipse-temurin:21-jre", "Or compile for the older runtime with <maven.compiler.release>17</maven.compiler.release> in pom.xml."],
      handled: false
    },
    {
      slug: "maven-release-version-not-supported",
      area: "Java",
      title: "Fatal error compiling: error: release version 21 not supported",
      match: ["release version \\d+ not supported", "invalid target release", "invalid source release"],
      where: "Maven and Gradle builds",
      cause: "pom.xml (or build.gradle) asks to compile for a newer Java than the JDK running the build has.",
      fix: ["Build with a JDK at least as new as the release you target, for example in GitHub Actions:", "$ - uses: actions/setup-java@v4\n  with: { distribution: temurin, java-version: 21 }", "In Docker use a matching build image, such as maven:3-eclipse-temurin-21. Check what Maven uses with mvn -v."],
      handled: false
    },
    {
      slug: "maven-there-are-test-failures",
      area: "Java",
      title: "[ERROR] There are test failures. Please refer to target/surefire-reports for the individual test results.",
      match: ["there are test failures", "surefire-reports for the individual test results", "tests run: .*failures: [1-9]"],
      where: "Maven Surefire in CI",
      cause: "One or more tests failed. The summary only points to the reports, and those disappear with the CI runner unless you keep them.",
      fix: ["Scroll up to the \"<<< FAILURE!\" lines, or keep the reports as job artifacts so you can read them after the run:", "$ artifacts: { when: always, paths: [target/surefire-reports/], reports: { junit: target/surefire-reports/TEST-*.xml } }   # GitLab", "With the JUnit report attached, GitLab and Jenkins show failed tests in the pipeline view."],
      handled: false
    },
    {
      slug: "java-no-main-manifest-attribute",
      area: "Java",
      title: "no main manifest attribute, in app.jar",
      match: ["no main manifest attribute", "could not find or load main class"],
      where: "Java containers",
      cause: "java -jar needs a jar that names its main class and contains its dependencies. A plain mvn package jar has neither, unless Spring Boot's plugin or a shade/assembly plugin repackages it. The Dockerfile may also copy the wrong jar (sources or the plain one).",
      fix: ["For Spring Boot, keep spring-boot-maven-plugin with its repackage goal and copy the repackaged jar. Otherwise add the Shade plugin with a ManifestResourceTransformer naming your main class.", "Copy one specific jar so the image doesn't pick a random one:", "$ COPY --from=build /src/target/app.jar /app/app.jar"],
      handled: false
    }
  ];

  function norm(s) { return String(s || '').toLowerCase(); }

  // One log line as people read it: no colour codes, no runner timestamp, no "##[error]" style prefix.
  function clean(line) {
    return String(line)
      .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
      .replace(/^\s*\d{4}-\d\d-\d\dT[\d:.]+Z?\s+/, '')
      .replace(/^##\[(error|warning|group|endgroup|debug|command)\]/, '')
      .replace(/\s+$/, '');
  }

  // For showing a line: column padding (kubectl, docker) squeezed to one space, and capped in length.
  const tidy = l => l.trim().replace(/\s{2,}/g, ' ').slice(0, 300);

  const RX = E.map(e => e.match.map(m => { try { return new RegExp(m, 'i'); } catch (x) { return null; } }).filter(Boolean));

  // Lines that look like the failure in a log no entry knows, last ones first (the real error is usually at the end).
  const BAD = /\b(error|err!|fatal|failed|failure|denied|forbidden|panic|exception|traceback|cannot|could not|couldn't|not found|no such|refused|timed? ?out|unauthorized|exit (code|status):? ?[1-9])/i;
  const NOISE = /^(\s*$|##\[|::|\$ |\+ )|cleaning up|^running with|^preparing|^getting source|^executing "|complete log of this run|debug-\d+\.log/i;

  // Scan a pasted log. Every entry whose patterns hit a line is a match, with the lines that hit (1-based).
  // Entries are ranked by how many of their patterns hit, then by how late in the log (the failure comes last).
  // A short query with no pattern hit (someone typing "helm in progress") falls back to word overlap.
  function scan(text) {
    const raw = String(text || '');
    if (!raw.trim()) return { matches: [], suspects: [], lines: 0 };
    const lines = raw.split(/\r?\n/).map(clean);
    const out = [];
    E.forEach((e, i) => {
      let pats = 0; const hit = new Map();
      for (const r of RX[i]) {
        let any = false;
        lines.forEach((l, n) => { if (l && r.test(l)) { any = true; if (!hit.has(n)) hit.set(n, l); } });
        if (any) pats++;
      }
      if (pats) {
        const at = [...hit.keys()].sort((a, b) => a - b);
        out.push({ e, pats, last: at[at.length - 1], lines: at.slice(-3).map(n => ({ n: n + 1, text: tidy(hit.get(n)) })) });
      }
    });
    out.sort((a, b) => b.pats - a.pats || b.last - a.last);
    let matches = out.map(({ e, lines }) => ({ e, lines }));
    const short = lines.filter(l => l.trim()).length <= 2 && raw.length < 300;
    if (!matches.length && short) {
      const words = [...new Set(norm(raw).split(/[^a-z0-9]+/).filter(w => w.length > 2))];
      matches = E.map(e => {
        const hay = norm(e.title + ' ' + e.where + ' ' + e.cause);
        return { e, score: words.filter(w => hay.includes(w)).length };
      }).filter(x => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 5).map(x => ({ e: x.e, lines: [] }));
    }
    const suspects = matches.length || short ? [] : lines
      .map((l, n) => ({ n: n + 1, text: tidy(l) }))
      .filter(x => BAD.test(x.text) && !NOISE.test(x.text))
      .filter((x, i, a) => a.findIndex(y => y.text === x.text) === i)
      .slice(-5);
    return { matches: matches.slice(0, 5), suspects, lines: lines.length };
  }

  // The entries alone, best first (kept for older callers).
  function lookup(text) { return scan(text).matches.map(m => m.e); }

  const api = { ERRORS: E, lookup, scan, clean };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PipelinePassErrors = api;
})(this);
