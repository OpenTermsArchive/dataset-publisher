# Open Terms Archive Dataset Publisher

This module publishes the datasets of an [Open Terms Archive](https://opentermsarchive.org) collection to GitHub or GitLab releases and to [data.gouv.fr](https://www.data.gouv.fr), so that they are listed in catalogues and kept in a history of releases. It reads the latest dataset that the engine generates and exposes through the Collection API, and publishes it to the platforms that do not hold it yet. For a high-level overview of Open Terms Archive’s wider goals and processes, please read its [public homepage](https://opentermsarchive.org).

For documentation, visit [docs.opentermsarchive.org](https://docs.opentermsarchive.org/collections/how-to/publish-datasets/).

## Testing

Use `npm test` to run all tests.

Use `npm run test:only <file.test.js>... [--watch]` to run specific test files. The `--watch` option enables running those tests each time a file changes.

- - -

## Contribute

To contribute to the Open Terms Archive Dataset Publisher, please refer to the [contributing guidelines](CONTRIBUTING.md) before submitting pull requests. Bugs can be reported or features requested by opening an issue.

## License

The code for this software is distributed under the [European Union Public Licence (EUPL) v1.2](https://joinup.ec.europa.eu/collection/eupl/eupl-text-eupl-12). In short, this [means](https://choosealicense.com/licenses/eupl-1.2/) you are allowed to read, use, modify and redistribute this source code, as long as you as you credit “Open Terms Archive Contributors” and make available any change you make to it under similar conditions.

Contact the core team over email at `contact@[project name without spaces].org` if you have any specific need or question regarding licensing.
