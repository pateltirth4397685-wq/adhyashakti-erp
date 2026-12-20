begin;
update payments  set bank_line_id = null where bank_line_id is not null;
update expenses  set bank_line_id = null where bank_line_id is not null;
update transfers set bank_line_id = null where bank_line_id is not null;
delete from bank_statement_lines;
delete from bank_statements;
commit;
