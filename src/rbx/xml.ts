// Reader for Roblox XML models (.rbxmx), the format most older catalog
// assets are still served in.

import { XMLParser } from 'fast-xml-parser'
import type { PropValue, RbxInstance } from './model'

type Node = Record<string, unknown> & { ':@'?: Record<string, string> }

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
})

const tagOf = (node: Node) => Object.keys(node).find((k) => k !== ':@')!
const childrenOf = (node: Node) => (node[tagOf(node)] as Node[] | undefined) ?? []

function textOf(nodes: Node[]): string {
  let out = ''
  for (const n of nodes) {
    if ('#text' in n) out += String(n['#text'])
  }
  return out
}

function readProp(type: string, node: Node): PropValue | undefined {
  const kids = childrenOf(node)
  switch (type) {
    case 'Content':
    case 'ContentId': {
      // <Content name="MeshId"><url>…</url></Content>, newer files may use <uri>
      const inner = kids.find((k) => ['url', 'uri'].includes(tagOf(k)))
      return inner ? textOf(childrenOf(inner)) : textOf(kids)
    }
    case 'string':
    case 'ProtectedString':
      return textOf(kids)
    case 'Vector3': {
      const axis = (a: string) => Number(textOf(childrenOf(kids.find((k) => tagOf(k) === a) ?? {})))
      return { x: axis('X'), y: axis('Y'), z: axis('Z') }
    }
    default:
      return undefined
  }
}

function readItem(node: Node): RbxInstance {
  const inst: RbxInstance = {
    className: node[':@']?.class ?? '',
    props: new Map(),
    children: [],
  }
  for (const child of childrenOf(node)) {
    const tag = tagOf(child)
    if (tag === 'Properties') {
      for (const prop of childrenOf(child)) {
        const name = prop[':@']?.name
        if (!name) continue
        const value = readProp(tagOf(prop), prop)
        if (value !== undefined) inst.props.set(name, value)
      }
    } else if (tag === 'Item') {
      inst.children.push(readItem(child))
    }
  }
  return inst
}

export function parseXmlModel(text: string): RbxInstance[] {
  const doc = parser.parse(text) as Node[]
  const root = doc.find((n) => tagOf(n) === 'roblox')
  if (!root) throw new Error('Not a Roblox XML model')
  return childrenOf(root)
    .filter((n) => tagOf(n) === 'Item')
    .map(readItem)
}
