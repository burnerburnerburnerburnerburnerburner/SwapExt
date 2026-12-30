'use strict';

const fs = require('node:fs/promises');
const yaml = require('js-yaml');
const toml = require('smol-toml');
const { XMLParser, XMLBuilder, XMLValidator } = require('fast-xml-parser');
const { readText } = require('./text');

const XML = { ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text' };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const readers = {
  json: JSON.parse,
  // The core schema leaves dates as written; the merge tag adds support for "<<".
  yaml: (text) => yaml.load(text, { schema: yaml.CORE_SCHEMA.withTags(yaml.mergeTag) }),
  toml: toml.parse,
  xml: (text) => {
    const valid = XMLValidator.validate(text);
    if (valid !== true) throw new Error(`${valid.err.msg} (line ${valid.err.line})`);
    return new XMLParser({
      ...XML, ignoreDeclaration: true, ignorePiTags: true, numberParseOptions: { leadingZeros: false, hex: false, eNotation: false },
    }).parse(text);
  },
};

/** TOML has no null, so those keys are dropped and counted. */
function withoutNulls(value, dropped) {
  if (Array.isArray(value)) {
    return value.filter((item) => item !== null || !(dropped.count += 1)).map((item) => withoutNulls(item, dropped));
  }
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== null || !(dropped.count += 1))
    .map(([key, item]) => [key, withoutNulls(item, dropped)]));
}

/** Element names can't contain spaces or start with a digit. */
function withXmlNames(value) {
  if (Array.isArray(value)) return value.map((item) => (Array.isArray(item) ? { item: withXmlNames(item) } : withXmlNames(item)));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (key === '#text') return [key, item];
    const attribute = key.startsWith('@') && !isObject(item) && !Array.isArray(item) ? '@' : '';
    const name = key.slice(attribute.length).replace(/[^\p{L}\p{N}_.:-]/gu, '_').replace(/^(?![\p{L}_])/u, '_');
    return [attribute + name, withXmlNames(item)];
  }));
}

function writeXml(value) {
  const keys = isObject(value) ? Object.keys(value) : [];
  const hasRoot = keys.length === 1 && !/^[@#]/.test(keys[0]) && !Array.isArray(value[keys[0]]);
  const root = hasRoot ? value : { root: isObject(value) ? value : { item: value } };
  const builder = new XMLBuilder({ ...XML, format: true, suppressEmptyNode: true, suppressBooleanAttributes: false });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build(withXmlNames(root))}`;
}

module.exports = async function convertData({ input, output, from, to }) {
  let value;
  try {
    value = readers[from]((await readText(input)).replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Invalid ${from.toUpperCase()}: ${error.message.split('\n')[0]}`, { cause: error });
  }
  if (value === undefined) value = null;
  // Reduces TOML dates and the like to plain values that every format shares.
  value = JSON.parse(JSON.stringify(value));

  let note;
  let text;
  if (to === 'json') text = `${JSON.stringify(value, null, 2)}\n`;
  else if (to === 'yaml') text = yaml.dump(value, { lineWidth: -1, noRefs: true });
  else if (to === 'xml') text = writeXml(value);
  else {
    const dropped = { count: 0 };
    const clean = withoutNulls(value, dropped);
    text = toml.stringify(isObject(clean) ? clean : { items: clean ?? [] });
    if (dropped.count) note = 'Empty (null) values were left out, as TOML has no way to store them';
  }
  await fs.writeFile(output, text);
  return { note };
};
