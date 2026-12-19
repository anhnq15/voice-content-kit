import React from 'react';
import { Img, staticFile } from 'remotion';

const clamp = (value) => Math.max(0, Math.min(1, value));
const colors = ['#37c9b4', '#8fa8ff', '#ffaf68', '#e39add', '#e4d381', '#8cd491'];
const number = (value) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 });

function Chart({ layout, progress, unit }) {
  const { items, chart, unit: suffix = '' } = layout;
  const max = Math.max(...items.map(({ value }) => value), 0);
  const min = Math.min(...items.map(({ value }) => value), 0);
  const range = max - min || 1;
  const color = (index) => items[index].color ?? colors[index];
  const points = items.map(({ value }, index) => [40 + index * 420 / (items.length - 1), 204 - (value - min) / range * 174]);
  let offset = 0;
  const scale = max || 1;
  const total = items.reduce((sum, { value }) => sum + value / scale, 0);
  return <>
    {chart === 'line' && <svg viewBox="0 0 500 230" style={{ width: '100%', maxHeight: unit * 0.46 }}>
      <path d="M40 20V204H460" stroke="#ffffff55" fill="none" />
      <polyline points={points.map((point) => point.join(',')).join(' ')} pathLength="1" strokeDasharray="1"
        strokeDashoffset={1 - progress} fill="none" stroke={colors[0]} strokeWidth="5" />
      {points.map(([x, y], index) => <circle key={index} cx={x} cy={y} r={5} fill={color(index)}
        opacity={Number(progress >= index / (points.length - 1))} />)}
    </svg>}
    {chart === 'donut' && <svg viewBox="0 0 120 120" style={{ width: '48%', margin: '0 auto', display: 'block' }}>
      <circle cx="60" cy="60" r="45" fill="none" stroke="#ffffff22" strokeWidth="15" />
      {items.map(({ value }, index) => {
        const share = value / scale / total;
        const length = Math.min(share, Math.max(0, progress - offset));
        const arc = <circle key={index} cx="60" cy="60" r="45" fill="none" pathLength="1" stroke={color(index)}
          strokeWidth="15" strokeDasharray={`${length} ${1 - length}`} strokeDashoffset={-offset}
          transform="rotate(-90 60 60)" />;
        offset += share;
        return arc;
      })}
    </svg>}
    {items.map(({ label, value }, index) => <div key={index} style={{ marginTop: '0.4em' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.6em' }}>
        <span>{label}</span><strong>{number(value)}{suffix}</strong>
      </div>
      {chart === 'bar' && <div style={{ height: '0.35em', background: '#ffffff22', borderRadius: 10, position: 'relative' }}>
        <div style={{ position: 'absolute', height: '100%', background: color(index), borderRadius: 10,
          left: `${100 * (Math.min(value * progress, 0) - min) / range}%`,
          width: `${100 * Math.abs(value * progress) / range}%` }} />
      </div>}
    </div>)}
  </>;
}

function Code({ layout, progress }) {
  const terminal = layout.kind === 'terminal';
  const lines = terminal ? [`$ ${layout.command}`, ...(layout.output ?? [])] : layout.lines;
  const highlighted = terminal ? (layout.highlight ? [layout.highlight] : []) : (layout.highlight ?? []);
  return <div style={{ background: '#090f1b', padding: '0.7em', borderRadius: '0.45em', fontFamily: 'monospace' }}>
    {(terminal || layout.filename || layout.lang) &&
      <strong style={{ color: '#99bbff', fontSize: '0.8em' }}>
        {terminal ? (layout.sourceLabel ?? 'Terminal') : (layout.filename ?? layout.lang)}
      </strong>}
    <pre style={{ margin: '0.5em 0 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '0.85em' }}>
      {lines.map((line, index) => <span key={index} style={{ display: 'block', minHeight: '1.4em',
        opacity: clamp(progress * (lines.length + 2) - index),
        background: highlighted.includes(index + 1) ? '#244b48' : undefined,
        color: terminal && index === 0 ? '#99f4c3' : '#e4eeff' }}>{line || ' '}</span>)}
    </pre>
  </div>;
}

function Stickman({ layout, progress, accent }) {
  const arms = { inspect: 'M70 50L47 61 M70 50L95 44', point: 'M70 50L46 69 M70 50L111 43',
    push: 'M70 50L108 60 M70 55L110 68', celebrate: 'M70 50L44 23 M70 50L97 23' };
  return <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', alignItems: 'center' }}>
    <svg viewBox="0 0 130 121" style={{ width: '100%', transform: `translateX(${(progress - 1) * 12}%)` }}>
      <circle cx="70" cy="30" r="12" fill="none" stroke="white" strokeWidth="5" />
      <path d={`M70 42V76L48 105 M70 76L91 105 ${arms[layout.action]}`} fill="none"
        stroke="white" strokeWidth="5" strokeLinecap="round" />
    </svg>
    <div style={{ padding: '0.6em', border: `2px solid ${accent}`, borderRadius: '0.45em' }}>
      <strong>{layout.panelTitle ?? layout.keyword}</strong>
      {layout.panelLines?.map((line, index) => <div key={index} style={{ fontFamily: 'monospace' }}>{line}</div>)}
      {layout.payoff && <div>{layout.payoff}</div>}
    </div>
  </div>;
}

export function SlideBody({ layout, assets, unit, style, progress }) {
  const panel = { background: '#ffffff15', borderRadius: '0.5em', padding: '0.55em 0.7em' };
  const stack = { display: 'grid', gap: '0.4em' };
  let body;
  switch (layout.kind) {
    case 'repo':
      body = <><code>{layout.repository}</code><p>{layout.subheading}</p>
        <small>{[layout.language, layout.stars !== undefined && `★ ${number(layout.stars)}`,
          layout.forks !== undefined && `Fork ${number(layout.forks)}`].filter(Boolean).join(' · ')}</small></>;
      break;
    case 'workflow':
    case 'sketch':
    case 'timeline':
      body = <div style={stack}>{(layout.steps ?? layout.items).map((item, index) => <div key={index} style={{
        ...panel, borderLeft: `0.18em solid ${style.accent}`, opacity: clamp(progress * 7 - index),
      }}><strong>{typeof item === 'string' ? item : (item.title ?? `${item.time} · ${item.label}`)}</strong>
        {(item.detail ?? item.sub) && <div style={{ fontSize: '0.8em' }}>{item.detail ?? item.sub}</div>}</div>)}</div>;
      break;
    case 'comparison':
      body = <div style={{ ...stack, gridTemplateColumns: '1fr 1fr' }}>
        {[layout.left, layout.right].map(({ title, points }, index) => <div key={index} style={{ ...panel,
          borderTop: `0.18em solid ${colors[index]}` }}><strong>{title}</strong>
          <ul style={{ paddingLeft: '1em', fontSize: '0.83em' }}>{points.map((point, i) => <li key={i}>{point}</li>)}</ul>
        </div>)}
      </div>;
      break;
    case 'quiz':
      body = <div style={stack}>{layout.options.map((option, index) => <div key={index} style={{ ...panel,
        borderLeft: progress > 0.62 && index + 1 === layout.answer ? `0.18em solid ${style.accent}` : undefined,
      }}>{option.key ?? String.fromCharCode(65 + index)} · {option.text ?? option}</div>)}
      {layout.explanation && progress > 0.62 && <div>{layout.explanation}</div>}</div>;
      break;
    case 'stat':
      body = <><small>{layout.tag}</small><div style={{ fontSize: '2.8em', fontWeight: 900, color: style.accent }}>
        {layout.prefix}{number(layout.value * clamp(progress * 2))}{layout.unit}</div>
        <strong>{layout.label}</strong>{layout.sub && <div>{layout.sub}</div>}</>;
      break;
    case 'chart':
      body = <Chart layout={layout} progress={clamp(progress * 2)} unit={unit} />;
      break;
    case 'logos':
      body = <><p>{layout.subheading}</p><div style={{ ...stack, gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
        {layout.items.map(({ label, assetId }, index) => <div key={index} style={{ ...panel, textAlign: 'center',
          opacity: clamp(progress * 8 - index) }}>
          {assetId && <Img src={staticFile(assets[assetId])} style={{ width: '100%', height: '1.7em', objectFit: 'contain' }} />}
          <div>{label}</div></div>)}</div></>;
      break;
    case 'terminal':
    case 'code':
      body = <Code layout={layout} progress={clamp(progress * 2)} />;
      break;
    case 'kinetic':
      body = <div style={{ ...stack, fontSize: '1.5em', fontWeight: 900 }}>
        {layout.phrases.map((phrase, index) => <div key={index} style={{ color: index % 2 ? style.accent : 'white',
          opacity: clamp(progress * 7 - index), transform: `translateX(${(clamp(progress * 7 - index) - 1) * 10}%)` }}>
          {phrase}</div>)}</div>;
      break;
    case 'stickman':
      body = <Stickman layout={layout} progress={progress} accent={style.accent} />;
      break;
    default:
      return null;
  }
  return <div style={{ fontSize: unit * 0.033, lineHeight: 1.32, overflowWrap: 'anywhere' }}>{body}</div>;
}
