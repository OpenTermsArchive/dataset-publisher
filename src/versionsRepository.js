import config from 'config';

const CONFIG_KEY = '@opentermsarchive/dataset-publisher.versionsRepositoryURL';

export function load() { // The repository whose releases hold the datasets on GitHub and GitLab
  const url = config.has(CONFIG_KEY) && config.get(CONFIG_KEY);

  if (!url) {
    throw new Error('"versionsRepositoryURL" is required in config at @opentermsarchive/dataset-publisher');
  }

  const [ owner, repo ] = URL.canParse(url) ? new URL(url).pathname.split('/').filter(Boolean) : [];

  if (!owner || !repo) {
    throw new Error(`"versionsRepositoryURL" must be the URL of a repository, such as https://github.com/owner/repository, in config at @opentermsarchive/dataset-publisher; it is "${url}"`);
  }

  return { url, owner, repo };
}
