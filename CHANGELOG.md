# Changelog

All changes that impact users of this module are documented in this file, in the [Common Changelog](https://common-changelog.org) format with some additional specifications defined in the CONTRIBUTING file. This codebase adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased [major]

> Development of this release was supported by the [NGI0 Commons Fund](https://nlnet.nl/project/Modular-OTA/), a fund established by [NLnet](https://nlnet.nl/) with financial support from the European Commission's [Next Generation Internet](https://www.ngi.eu) programme, under the aegis of DG CNECT under grant agreement N°101069594.

### Added

- Publish the dataset publishing, previously part of the engine, as the standalone `@opentermsarchive/dataset-publisher` package; it publishes the latest dataset served by the Collection API of an engine of version 16.0.0 or later to GitHub or GitLab releases and to data.gouv.fr, instead of being called by the engine right after generating the dataset: see [how to publish datasets](https://docs.opentermsarchive.org/collections/how-to/publish-datasets/) to install it in a collection
- Add the `ota-dataset-publisher publish` command, publishing the latest dataset to the platforms that do not hold it yet once, or at a regular interval with the `--schedule` option
- Complete a GitHub or GitLab release left without its archive by an interrupted publication, instead of failing on the existing release
- Link the GitLab package file left by a publication that could not link it to the release, instead of uploading the archive again at every check
- Keep a GitHub release archive uploaded by another publication while the dataset was downloaded, instead of deleting it to upload it again
- Retry a platform that failed at the next check without blocking the others, and report its failure as an error once per dataset, then as a warning; a Collection API that stops answering is reported the same way
- Exit with an error status when the dataset could not be published to every platform, when the command runs without the `--schedule` option
- Send a refusal to start by email too, when `logger.sendMailOnError` is configured, and let the error emails go out before the command exits with an error status
- Log an error email that could not be sent as a warning, instead of crashing the publisher
- Fail when GitLab refuses a request, instead of linking a missing package to the release and considering the dataset published
- Report a conflict when a GitLab release links another archive under the same name, such as a dataset generated again the same day, by comparing the SHA-256 of its package file, instead of considering the dataset published
- Give up a request left without answer, after a minute, or two hours when it carries the archive, instead of waiting for it indefinitely, and name the request and the delay in the error, also when the response stops while its body is read

### Changed

- **Breaking:** Nest the configuration under the `@opentermsarchive/dataset-publisher` key instead of `@opentermsarchive/engine.dataset`; move the `datagouv` entry there and the `apiBaseURL` entry of GitLab to `gitlab.apiBaseURL`, copy the `versionsRepositoryURL` entry, required by every platform as the release notes and the data.gouv.fr description link to it, which the engine still uses for the README of the dataset, and add the required `collectionApi.url` entry; the dataset title is now read from the Collection API
- **Breaking:** Read the platform tokens from the `OTA_DATASET_PUBLISHER_GITHUB_TOKEN`, `OTA_DATASET_PUBLISHER_GITLAB_TOKEN` and `OTA_DATASET_PUBLISHER_DATAGOUV_API_KEY` environment variables instead of `OTA_ENGINE_GITHUB_TOKEN`, `OTA_ENGINE_GITLAB_RELEASES_TOKEN` and `OTA_ENGINE_DATAGOUV_API_KEY`, and refuse to start without any of them, with an incomplete configuration of a platform, or when the Collection API is not found or belongs to an engine older than 16.0.0, instead of failing when a dataset is published
- **Breaking:** Remove the `--publish` option from the `dataset:schedule` script of the collection `package.json` when installing this module, so that the engine and this module do not publish the same dataset at the same time
