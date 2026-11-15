import Handlebars from 'handlebars'
import fs from 'fs-extra'
import path from 'path'
import { packageRoot } from './shared/package-root'

const templates: Record<string, HandlebarsTemplateDelegate<any>> = {}

export async function buildStringFromTemplate(
    templatePath: string,
    data: unknown
) {
    if (!templates[templatePath]) {
        let contents = fs
            .readFileSync(path.join(packageRoot(), 'assets', templatePath))
            .toString()

        templates[templatePath] = Handlebars.compile(contents)
    }
    return templates[templatePath](data)
}

export async function buildFileFromTemplate(
    templatePath: string,
    destinationPath: string,
    data: unknown
) {
    fs.writeFileSync(
        destinationPath,
        await buildStringFromTemplate(templatePath, data)
    )
}
