-- House style: no em dashes in customer-facing copy. Use full stops (or a
-- comma/parentheses where a full stop would break a list or a label).

UPDATE public.product_variants
SET label = '12-Month Supply (4 Bottles)'
WHERE label = '12-Month Supply — 4 Bottles';

UPDATE public.field_notes
SET body = replace(replace(replace(replace(body,
      'is almost always water — commonly sixty',
      'is almost always water. Commonly sixty'),
      'lies flat again — which is why skin changes within seconds',
      'lies flat again. That is why skin changes within seconds'),
      'not technically an oil at all — it is a liquid wax',
      'not technically an oil at all. It is a liquid wax'),
      'buy the cream — we will cope.',
      'buy the cream. We will cope.')
WHERE slug = 'why-we-left-the-water-out';

UPDATE public.field_notes
SET body = replace(replace(body,
      'when you cannot — that one is not negotiable',
      'when you cannot. That one is not negotiable'),
      'If you have a specific problem — persistent acne, pigmentation, rosacea — there are actives',
      'If you have a specific problem like persistent acne, pigmentation or rosacea, there are actives')
WHERE slug = 'how-it-got-this-complicated';
