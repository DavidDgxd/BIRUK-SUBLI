import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import StaffIntakeForm from './StaffIntakeForm.jsx';

/*
 * The photo-caption and lost-report panels are not part of this contract and
 * pull in their own network/context assumptions; stub them so the static
 * render focuses on the private verification notes field.
 */
vi.mock('./AnnouncementDraft.jsx', () => ({ default: () => null }));
vi.mock('./LostReportFlags.jsx', () => ({ default: () => null }));

function render(props = {}) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <StaffIntakeForm
        office={{ id: 'office-1', name: 'University of Baguio Security Office' }}
        staffEmail="staff@example.test"
        {...props}
      />
    </MemoryRouter>,
  );
}

describe('StaffIntakeForm private verification notes', () => {
  it('caps the notes textarea at 100 characters', () => {
    const html = render();

    expect(html).toContain('Private verification notes');
    expect(html).toMatch(/<textarea[^>]*maxlength="100"/i);
  });

  it('shows the live remaining count and a plain-language cap hint', () => {
    const html = render();

    // Nothing typed yet, so all 100 characters remain.
    expect(html).toContain('100 characters remaining');
    expect(html).toContain('Keep it to');
    expect(html).toContain('characters or fewer');
  });
});
